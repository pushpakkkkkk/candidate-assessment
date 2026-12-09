const crypto = require('crypto');
const { db } = require('./db');

const GRACE_MS = 15 * 1000; // allowance for network lag at the deadline
const SESSION_MS = 12 * 60 * 60 * 1000;

// ---------- sessions (cookie "sid" -> sessions table) ----------
function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function cookie(req, value, maxAge) {
  const secure = req.secure || req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  return `sid=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${secure}`;
}

async function startSession(req, res, role, userId) {
  const token = crypto.randomBytes(24).toString('hex');
  await db.run('INSERT INTO sessions (token, role, user_id, created_at) VALUES (?, ?, ?, ?)', [token, role, userId, Date.now()]);
  // Housekeeping: drop expired sessions.
  await db.run('DELETE FROM sessions WHERE created_at < ?', [Date.now() - SESSION_MS]);
  res.setHeader('Set-Cookie', cookie(req, token, SESSION_MS / 1000));
}

async function endSession(req, res) {
  const sid = parseCookies(req.headers.cookie).sid;
  if (sid) await db.run('DELETE FROM sessions WHERE token = ?', [sid]);
  res.setHeader('Set-Cookie', cookie(req, '', 0));
}

async function sessionMiddleware(req, _res, next) {
  const sid = parseCookies(req.headers.cookie).sid;
  if (sid) {
    const s = await db.get('SELECT * FROM sessions WHERE token = ?', [sid]);
    if (s && Date.now() - s.created_at < SESSION_MS) req.session = s;
  }
  next();
}

// ---------- access codes ----------
async function newAccessCode(q = db) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I
  for (;;) {
    let code = '';
    for (let i = 0; i < 6; i++) code += chars[crypto.randomInt(chars.length)];
    if (!(await q.get('SELECT 1 AS x FROM candidates WHERE access_code = ?', [code]))) return code;
  }
}

// ---------- test timing ----------
function deadlineOf(candidate, test) {
  return candidate.started_at + test.duration_min * 60 * 1000;
}

// Closes an attempt whose time has run out. Returns the (possibly updated) candidate.
async function expireIfNeeded(candidate, test) {
  if (candidate.status === 'in_progress' && Date.now() > deadlineOf(candidate, test) + GRACE_MS) {
    const at = deadlineOf(candidate, test);
    await db.run("UPDATE candidates SET status = 'submitted', submitted_at = ? WHERE id = ?", [at, candidate.id]);
    return { ...candidate, status: 'submitted', submitted_at: at };
  }
  return candidate;
}

async function expireAllForTest(test) {
  const rows = await db.all("SELECT * FROM candidates WHERE test_id = ? AND status = 'in_progress'", [test.id]);
  for (const c of rows) await expireIfNeeded(c, test);
}

// ---------- questions & scoring ----------
async function getQuestions(testId) {
  const rows = await db.all('SELECT * FROM questions WHERE test_id = ? ORDER BY position, id', [testId]);
  return rows.map((q) => ({ ...q, options: JSON.parse(q.options) }));
}

async function getResponses(candidateId) {
  const map = {};
  for (const r of await db.all('SELECT question_id, answer FROM responses WHERE candidate_id = ?', [candidateId])) {
    map[r.question_id] = r.answer;
  }
  return map;
}

// All responses for a test in one query: { candidateId: { questionId: answer } }
async function getResponsesForTest(testId) {
  const rows = await db.all(
    'SELECT r.candidate_id, r.question_id, r.answer FROM responses r JOIN candidates c ON c.id = r.candidate_id WHERE c.test_id = ?', [testId]);
  const map = {};
  for (const r of rows) (map[r.candidate_id] ??= {})[r.question_id] = r.answer;
  return map;
}

// Scores are computed live so fixing the answer key re-scores everyone.
function scoreCandidate(questions, responses = {}) {
  let score = 0;
  let answered = 0;
  const byCategory = {};
  for (const q of questions) {
    const given = responses[q.id];
    const correct = !!q.answer && given === q.answer;
    if (given) answered++;
    if (correct) score++;
    const cat = q.category || 'General';
    byCategory[cat] ??= { score: 0, total: 0 };
    byCategory[cat].total++;
    if (correct) byCategory[cat].score++;
  }
  const total = questions.length;
  return { score, total, answered, percent: total ? Math.round((score / total) * 100) : 0, byCategory };
}

module.exports = {
  startSession, endSession, sessionMiddleware, newAccessCode,
  deadlineOf, expireIfNeeded, expireAllForTest, getQuestions, getResponses, getResponsesForTest, scoreCandidate, GRACE_MS,
};
