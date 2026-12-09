// The Express app, shared by the local server (server.js) and the Netlify function.
const path = require('path');
const express = require('express');
const { ready } = require('./db');
const core = require('./core');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', true);
app.use(express.static(path.join(__dirname, '..', 'public')));
app.use(async (_req, _res, next) => { await ready(); next(); });
app.use(express.urlencoded({ extended: false, limit: '1mb' }));
app.use(express.json({ limit: '100kb' }));
app.use(core.sessionMiddleware);

app.use('/admin', require('./admin'));
app.use('/', require('./candidate'));

app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(500).send('Something went wrong. Please go back and try again.');
});

module.exports = app;
