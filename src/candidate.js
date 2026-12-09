import express from 'express';
import { db } from './db.js';
import { esc, layout, LETTERS } from './html.js';
import * as core from './core.js';

const router = express.Router();
const UPSERT_RESPONSE = `INSERT INTO responses (candidate_id, question_id, answer, answered_at) VALUES (?, ?, ?, ?)
  ON CONFLICT (candidate_id, question_id) DO UPDATE SET answer = excluded.answer, answered_at = excluded.answered_at`;
const NAV = '<a href="/logout">Log out</a>';

router.get('/', (req, res) => {
  if (req.session?.role === 'candidate') return res.redirect('/test');
  if (req.session?.role === 'admin') return res.redirect('/admin');
  res.send(layout({
    title: 'Candidate login',
    flash: req.query.msg,
    body: `<div class="card narrow">
      <h1>Candidate login</h1>
      <p class="muted">Enter the email address and access code you received.</p>
      <form method="post" action="/login">
        <label>Email <input name="email" type="email" required autofocus></label>
        <label>Access code <input name="code" required autocomplete="off" style="text-transform:uppercase;letter-spacing:.15em"></label>
        <button class="btn primary">Continue</button>
      </form>
      <p class="muted small"><a href="/admin/login">Admin login</a></p>
    </div>`,
  }));
});

router.post('/login', async (req, res) => {
  const code = String(req.body.code || '').trim().toUpperCase();
  const email = String(req.body.email || '').trim().toLowerCase();
  const c = await db.get('SELECT * FROM candidates WHERE access_code = ?', [code]);
  if (!c || c.email !== email) return res.redirect('/?msg=' + encodeURIComponent('Email or access code is not correct.'));
  await core.startSession(req, res, 'candidate', c.id);
  res.redirect('/test');
});

router.get('/logout', async (req, res) => {
  await core.endSession(req, res);
  res.redirect('/');
});

async function loadCandidate(req, res, next) {
  if (req.session?.role !== 'candidate') {
    return req.accepts('html') && req.method === 'GET' ? res.redirect('/') : res.status(401).json({ error: 'Please log in again.' });
  }
  const c = await db.get('SELECT * FROM candidates WHERE id = ?', [req.session.user_id]);
  if (!c) return res.redirect('/logout');
  req.test = await db.get('SELECT * FROM tests WHERE id = ?', [c.test_id]);
  req.candidate = await core.expireIfNeeded(c, req.test);
  next();
}

router.get('/test', loadCandidate, async (req, res) => {
  const { candidate: c, test: t } = req;
  const questions = await core.getQuestions(t.id);
  const page = (body) => res.send(layout({ title: t.title, nav: NAV, body, flash: req.query.msg, bodyClass: 'cand' }));

  if (c.status === 'submitted') {
    const answered = Object.keys(await core.getResponses(c.id)).length;
    return page(`<section class="sheet narrow done">
      <div class="done-mark" aria-hidden="true"></div>
      <h1>Your answers have been submitted</h1>
      <p>Thank you, ${esc(c.name)}. You answered ${answered} of ${questions.length} questions in <strong>${esc(t.title)}</strong>.</p>
      <p class="muted">The hiring team will review your test and contact you. You can close this window now.</p>
    </section>`);
  }

  if (c.status === 'not_started') {
    return page(`<section class="sheet narrow cover">
      <p class="muted">Welcome, ${esc(c.name)}</p>
      <h1>${esc(t.title)}</h1>
      <dl class="cover-facts">
        <div><dt>Questions</dt><dd>${questions.length}</dd></div>
        <div><dt>Time allowed</dt><dd>${t.duration_min} min</dd></div>
        <div><dt>Marks</dt><dd>1 per question</dd></div>
      </dl>
      <h2>Before you start</h2>
      <ul class="rules">
        ${t.description ? `<li class="pre">${esc(t.description)}</li>` : ''}
        <li>Each question has one best answer. Pick it by clicking the option or pressing A, B, C or D.</li>
        <li>Use <b>Previous</b> and <b>Save &amp; next</b>, or the numbered grid, to move between questions. You can change an answer any time before you submit.</li>
        <li>Use <b>Mark for review</b> to flag a question you want to come back to.</li>
        <li>The timer starts when you click Start test and keeps running if you close the page. Your answers are saved as you go, and the test submits itself when time runs out.</li>
      </ul>
      ${questions.length ? `<form method="post" action="/test/start" class="start">
          <label class="agree"><input type="checkbox" required> I have read the instructions</label>
          <button class="btn primary big">Start test</button>
        </form>`
        : '<p class="flash warn">This test has no questions yet. Contact the person who sent you the access code.</p>'}
    </section>`);
  }

  // In progress: one question at a time, with a question grid to jump around.
  const resp = await core.getResponses(c.id);
  const remainingMs = Math.max(0, core.deadlineOf(c, t) - Date.now());
  const total = questions.length;

  const items = questions.map((q, i) => `
    <fieldset class="question" id="q-${i + 1}" data-index="${i}" data-qid="${q.id}">
      <legend class="q-meta">
        <span class="q-count">Question ${i + 1} of ${total}</span>
        ${q.section ? `<span class="q-section">${esc(q.section)}</span>` : ''}
      </legend>
      <p class="q-text">${esc(q.text)}</p>
      <div class="options">
        ${q.options.map((o, k) => o ? `<label class="option">
          <input type="radio" name="q${q.id}" value="${LETTERS[k]}" ${resp[q.id] === LETTERS[k] ? 'checked' : ''}>
          <span class="bubble" aria-hidden="true">${LETTERS[k]}</span>
          <span class="option-text">${esc(o)}</span>
        </label>` : '').join('')}
      </div>
    </fieldset>`).join('');

  const grid = questions.map((q, i) => `<a class="cell${resp[q.id] ? ' answered' : ''}" href="#q-${i + 1}" data-index="${i}" aria-label="Question ${i + 1}">${i + 1}</a>`).join('');

  res.send(layout({
    title: t.title,
    bare: true,
    bodyClass: 'exam',
    body: `
    <header class="exam-head">
      <div class="exam-title">
        <strong>${esc(t.title)}</strong>
        <span>${esc(c.name)}</span>
      </div>
      <div class="exam-timer" id="timer" role="timer" aria-live="off" title="Time left">--:--</div>
    </header>

    <form id="exam" class="exam-body" method="post" action="/test/submit"
          data-remaining="${remainingMs}" data-total="${total}" data-key="exam-${c.id}">
      <section class="paper" aria-label="Question">
        ${items}
        <nav class="q-nav">
          <button type="button" class="btn" id="prev">Previous</button>
          <button type="button" class="btn review" id="review" aria-pressed="false">Mark for review</button>
          <button type="button" class="btn" id="clear">Clear answer</button>
          <button type="button" class="btn primary next" id="next">Save &amp; next</button>
        </nav>
      </section>

      <aside class="palette" aria-label="Question grid">
        <div class="palette-head">
          <strong id="answered-count">0 of ${total} answered</strong>
          <span id="save" class="save-state" aria-live="polite"></span>
        </div>
        <div class="grid">${grid}</div>
        <ul class="legend">
          <li><span class="cell answered"></span>Answered</li>
          <li><span class="cell"></span>Not answered</li>
          <li><span class="cell marked"></span>Marked for review</li>
          <li><span class="cell current"></span>Current question</li>
        </ul>
        <button type="button" class="btn primary block js-only" id="finish">Submit test</button>
        <noscript><button class="btn primary block">Submit test</button></noscript>
      </aside>

      <dialog id="confirm" class="confirm">
        <h2>Submit your test?</h2>
        <p id="confirm-summary"></p>
        <p class="muted">After you submit, you can't change your answers.</p>
        <div class="confirm-actions">
          <button type="button" class="btn" id="cancel-submit">Back to the test</button>
          <button type="submit" class="btn primary">Submit test</button>
        </div>
      </dialog>
    </form>
    <div class="timeup" id="timeup" hidden><div class="sheet narrow"><h2>Time is up</h2><p>Submitting your answers…</p></div></div>`,
    scripts: '<script src="/exam.js" defer></script>',
  }));
});

router.post('/test/start', loadCandidate, async (req, res) => {
  if (req.candidate.status === 'not_started' && (await core.getQuestions(req.test.id)).length) {
    await db.run("UPDATE candidates SET status = 'in_progress', started_at = ? WHERE id = ? AND status = 'not_started'", [Date.now(), req.candidate.id]);
  }
  res.redirect('/test');
});

router.post('/test/answer', loadCandidate, async (req, res) => {
  const { candidate: c } = req;
  if (c.status !== 'in_progress') return res.status(409).json({ error: 'This test is closed.', closed: true });
  const qid = Number(req.body?.questionId) || 0;
  const answer = String(req.body?.answer || '');
  const q = await db.get('SELECT * FROM questions WHERE id = ? AND test_id = ?', [qid, c.test_id]);
  if (q && answer === '') { // "Clear answer"
    await db.run('DELETE FROM responses WHERE candidate_id = ? AND question_id = ?', [c.id, q.id]);
    return res.json({ ok: true });
  }
  if (!q || !LETTERS.includes(answer) || !JSON.parse(q.options)[LETTERS.indexOf(answer)]) return res.status(400).json({ error: 'Invalid answer.' });
  await db.run(UPSERT_RESPONSE, [c.id, q.id, answer, Date.now()]);
  res.json({ ok: true });
});

router.post('/test/submit', loadCandidate, async (req, res) => {
  const { candidate: c, test: t } = req;
  if (c.status === 'in_progress') {
    // Save whatever the form carries too, in case a background save was lost.
    const questions = await core.getQuestions(t.id);
    await db.tx(async (q) => {
      for (const qu of questions) {
        const a = req.body?.['q' + qu.id];
        if (LETTERS.includes(a) && qu.options[LETTERS.indexOf(a)]) await q.run(UPSERT_RESPONSE, [c.id, qu.id, a, Date.now()]);
      }
      const now = Math.min(Date.now(), core.deadlineOf(c, t));
      await q.run("UPDATE candidates SET status = 'submitted', submitted_at = ? WHERE id = ?", [now, c.id]);
    });
  }
  res.redirect('/test');
});

export default router;
