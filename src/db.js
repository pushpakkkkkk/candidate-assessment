// Database access with two interchangeable backends:
//   - Postgres via Netlify Database (on Netlify, or locally when DATABASE_URL is set)
//   - SQLite file in ./data (local runs, no setup needed)
// Queries are written with "?" placeholders and work on both.
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { getDatabase } from '@netlify/database';
import { PG_SCHEMA, SQLITE_SCHEMA } from './schema.js';

const moduleDir = path.dirname(fileURLToPath(import.meta.url));

// Postgres returns BIGINT / COUNT(*) as strings; these columns are always numbers.
const NUMERIC = new Set([
  'id', 'test_id', 'question_id', 'candidate_id', 'user_id', 'position', 'duration_min',
  'created_at', 'started_at', 'submitted_at', 'answered_at', 'n', 'p', 'n_questions', 'n_candidates', 'n_submitted',
]);
function fixRow(row) {
  for (const k in row) if (NUMERIC.has(k) && typeof row[k] === 'string') row[k] = Number(row[k]);
  return row;
}
const toPg = (sql) => { let i = 0; return sql.replace(/\?/g, () => '$' + ++i); };

// queryable.query() may return node-postgres results ({ rows }) or, for Neon's HTTP client, the rows array.
function pgClient(queryable) {
  const q = async (sql, params = []) => {
    const r = await queryable.query(toPg(sql), params);
    return (Array.isArray(r) ? r : r.rows).map(fixRow);
  };
  return {
    all: q,
    get: async (sql, params) => (await q(sql, params))[0],
    run: async (sql, params) => { await q(sql, params); },
  };
}

function sqliteClient(conn) {
  return {
    all: async (sql, params = []) => conn.prepare(sql).all(...params),
    get: async (sql, params = []) => conn.prepare(sql).get(...params),
    run: async (sql, params = []) => { conn.prepare(sql).run(...params); },
  };
}

let backend; // { client, tx(fn) }

async function createBackend() {
  const usePg = process.env.DB_BACKEND === 'netlify' || !!process.env.DATABASE_URL;
  if (usePg) {
    const opts = process.env.DATABASE_URL ? { connectionString: process.env.DATABASE_URL } : undefined;
    const conn0 = getDatabase(opts);
    // In Netlify Functions ("serverless" driver) WebSocket pools don't survive between invocations,
    // so single queries go over Neon's stateless HTTP client and each transaction gets its own short-lived pool.
    const serverless = conn0.driver === 'serverless';
    const client = pgClient(serverless ? conn0.httpClient : conn0.pool);

    async function withPool(fn) {
      if (!serverless) return fn(conn0.pool);
      const { pool } = getDatabase(opts);
      try { return await fn(pool); } finally { await pool.end().catch(() => {}); }
    }

    // The deploy migration normally creates the tables already; this makes sure (no-op if present).
    const { t } = await client.get("SELECT to_regclass('responses') IS NOT NULL AS t");
    if (!t) for (const stmt of PG_SCHEMA.split(';').map((s) => s.trim()).filter(Boolean)) await client.run(stmt);

    return {
      kind: 'postgres',
      client,
      tx: (fn) => withPool(async (pool) => {
        const c = await pool.connect();
        try {
          await c.query('BEGIN');
          const r = await fn(pgClient(c));
          await c.query('COMMIT');
          return r;
        } catch (e) {
          await c.query('ROLLBACK').catch(() => {});
          throw e;
        } finally {
          c.release();
        }
      }),
    };
  }

  // Loaded only for local runs; the Netlify function never needs it.
  const { DatabaseSync } = await import('node:sqlite');
  const dir = process.env.DATA_DIR || path.join(moduleDir, '..', 'data');
  fs.mkdirSync(dir, { recursive: true });
  const conn = new DatabaseSync(path.join(dir, 'assessment.db'));
  conn.exec(SQLITE_SCHEMA);
  const client = sqliteClient(conn);
  return {
    kind: 'sqlite',
    client,
    async tx(fn) {
      conn.exec('BEGIN');
      try {
        const r = await fn(client);
        conn.exec('COMMIT');
        return r;
      } catch (e) {
        conn.exec('ROLLBACK');
        throw e;
      }
    },
  };
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  return `${salt}:${crypto.scryptSync(password, salt, 64).toString('hex')}`;
}

function verifyPassword(password, stored) {
  const [salt, hash] = String(stored).split(':');
  return crypto.timingSafeEqual(crypto.scryptSync(password, salt, 64), Buffer.from(hash, 'hex'));
}

let readyPromise;
function ready() {
  readyPromise ??= (async () => {
    backend = await createBackend();
    const { n } = await backend.client.get('SELECT COUNT(*) AS n FROM admins');
    if (!n) {
      const user = process.env.ADMIN_USER || 'admin';
      const pass = process.env.ADMIN_PASSWORD || 'admin123';
      await backend.client.run('INSERT INTO admins (username, password_hash) VALUES (?, ?) ON CONFLICT (username) DO NOTHING', [user, hashPassword(pass)]);
      console.log(`Created admin account "${user}".`);
    }
    return backend;
  })().catch((e) => { readyPromise = undefined; throw e; });
  return readyPromise;
}

// Shared client; call ready() (done by middleware) before the first query.
const db = {
  all: (s, p) => backend.client.all(s, p),
  get: (s, p) => backend.client.get(s, p),
  run: (s, p) => backend.client.run(s, p),
  tx: (fn) => backend.tx(fn),
  kind: () => backend?.kind,
};

export { db, ready, hashPassword, verifyPassword };
