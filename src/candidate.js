const express = require('express');
const { db } = require('./db');
const { esc, layout, LETTERS } = require('./html');
const core = require('./core');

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
      <p class="muted small"><a href="/admin/login">Admin login →</a></p>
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
  const page = (body) => res.send(layout({ title: t.title, nav: NAV, body, flash: req.query.msg }));

  if (c.status === 'submitted') {
    return page(`<div class="card narrow center">
      <h1>Thank you, ${esc(c.name)}</h1>
      <p>Your answers for <strong>${esc(t.title)}</strong> have been submitted.</p>
      <p class="muted">You can close this window now.</p>
    </div>`);
  }

  if (c.status === 'not_started') {
    return page(`<div class="card narrow">
      <h1>${esc(t.title)}</h1>
      <p>Welcome, <strong>${esc(c.name)}</strong>.</p>
      <ul class="facts"><li><strong>${questions.length}</strong> multiple-choice questions</li><li><strong>${t.duration_min}</strong> minutes</li></ul>
      ${t.description ? `<p class="pre">${esc(t.description)}</p>` : ''}
      <p class="muted small">The timer starts when you click Start and keeps running even if you close the page. Your answers are saved as you go.</p>
      ${questions.length ? `<form method="post" action="/test/start"><button class="btn primary big">Start test</button></form>` : '<p class="flash warn">This test has no questions yet. Please contact the administrator.</p>'}
    </div>`);
  }

  // In progress
  const resp = await core.getResponses(c.id);
  const remainingMs = core.deadlineOf(c, t) - Date.now();
  let lastSection = null;
  const items = questions.map((q, i) => {
    const sec = q.section && q.section !== lastSection ? `<h3 class="section">${esc(q.section)}</h3>` : '';
    lastSection = q.section;
    return `${sec}<fieldset class="q card" data-qid="${q.id}">
      <legend><span class="qnum">Q${i + 1}</span></legend>
      <p class="qtext">${esc(q.text)}</p>
      ${q.options.map((o, k) => o ? `<label class="answer"><input type="radio" name="q${q.id}" value="${LETTERS[k]}" ${resp[q.id] === LETTERS[k] ? 'checked' : ''}><span><b>${LETTERS[k]}.</b> ${esc(o)}</span></label>` : '').join('')}
    </fieldset>`;
  }).join('');

  res.send(layout({
    title: t.title,
    nav: NAV,
    bodyClass: 'taking',
    body: `
    <div class="testbar">
      <strong>${esc(t.title)}</strong>
      <span id="progress"></span>
      <span id="save" class="muted small"></span>
      <span id="timer" class="timer"></span>
    </div>
    <form id="testform" method="post" action="/test/submit">
      ${items}
      <div class="card center"><button class="btn primary big" id="submitbtn">Submit test</button></div>
    </form>
    <script>
    (function () {
      var deadline = Date.now() + ${Math.max(0, remainingMs)};
      var total = ${questions.length};
      var form = document.getElementById('testform');
      var timer = document.getElementById('timer');
      var saveEl = document.getElementById('save');
      var submitting = false;

      function answered() { return form.querySelectorAll('input[type=radio]:checked').length; }
      function progress() { document.getElementById('progress').textContent = answered() + ' / ' + total + ' answered'; }
      progress();

      form.addEventListener('change', function (e) {
        if (e.target.type !== 'radio') return;
        progress();
        saveEl.textContent = 'Saving…';
        fetch('/test/answer', { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ questionId: Number(e.target.closest('[data-qid]').dataset.qid), answer: e.target.value }) })
          .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
          .then(function (x) {
            if (x.ok) { saveEl.textContent = 'All answers saved'; return; }
            if (x.j.closed) { location.href = '/test'; return; }
            saveEl.textContent = x.j.error || 'Not saved — check your connection';
          })
          .catch(function () { saveEl.textContent = 'Not saved — check your connection'; });
      });

      form.addEventListener('submit', function (e) {
        if (submitting) return;
        var left = total - answered();
        var msg = left ? 'You have ' + left + ' unanswered question(s). Submit anyway?' : 'Submit your answers? You cannot change them afterwards.';
        if (!confirm(msg)) e.preventDefault(); else submitting = true;
      });

      function tick() {
        var ms = deadline - Date.now();
        if (ms <= 0) {
          timer.textContent = '0:00';
          if (!submitting) { submitting = true; form.submit(); }
          return;
        }
        var s = Math.ceil(ms / 1000);
        timer.textContent = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0') + ' left';
        timer.classList.toggle('low', s <= 300);
        setTimeout(tick, 250);
      }
      tick();
    })();
    </script>`,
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

module.exports = router;
