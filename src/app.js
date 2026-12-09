// The Express app, shared by the local server (server.js) and the Netlify function.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { ready } from './db.js';
import * as core from './core.js';
import adminRouter from './admin.js';
import candidateRouter from './candidate.js';

const moduleDir = path.dirname(fileURLToPath(import.meta.url));

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', true);
app.use(express.static(path.join(moduleDir, '..', 'public')));
app.use(async (_req, _res, next) => { await ready(); next(); });
app.use(express.urlencoded({ extended: false, limit: '1mb' }));
app.use(express.json({ limit: '100kb' }));
app.use(core.sessionMiddleware);

app.use('/admin', adminRouter);
app.use('/', candidateRouter);

app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(500).send('Something went wrong. Please go back and try again.');
});

export default app;
