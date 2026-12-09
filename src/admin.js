const express = require('express');
const multer = require('multer');
const { db, hashPassword, verifyPassword } = require('./db');
const { esc, layout, fmtDate, fmtDuration, statusBadge, LETTERS } = require('./html');
const core = require('./core');
const { questionsFromPdf } = require('./pdfQuestions');
const QUESTION_SETS = require('../question-sets');

const router = express.Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 4 * 1024 * 1024 }, // Netlify functions accept ~4.5 MB uploads
  fileFilter: (_req, file, cb) => cb(null, /pdf$/i.test(file.mimetype) || /\.pdf$/i.test(file.originalname)),
});

const builtInSets = () => QUESTION_SETS;

const NAV = `<a href="/admin">Tests</a><a href="/admin/password">Password</a><a href="/admin/logout">Log out</a>`;
const page = (req, title, body) => layout({ title, body, nav: NAV, flash: req.query.msg });
const back = (res, url, msg) => res.redirect(url + (msg ? (url.includes('?') ? '&' : '?') + 'msg=' + encodeURIComponent(msg) : ''));

// ---------- auth ----------
router.get('/login', (req, res) => {
  res.send(layout({
    title: 'Admin login',
    flash: req.query.msg,
    body: `<div class="card narrow">
      <h1>Admin login</h1>
      <form method="post" action="/admin/login">
        <label>Username <input name="username" required autofocus></label>
        <label>Password <input name="password" type="password" required></label>
        <button class="btn primary">Log in</button>
      </form>
      <p class="muted small"><a href="/">Candidate login →</a></p>
    </div>`,
  }));
});

router.post('/login', async (req, res) => {
  const a = await db.get('SELECT * FROM admins WHERE username = ?', [String(req.body.username || '').trim()]);
  if (!a || !verifyPassword(String(req.body.password || ''), a.password_hash)) return back(res, '/admin/login', 'Wrong username or password.');
  await core.startSession(req, res, 'admin', a.id);
  res.redirect('/admin');
});

router.get('/logout', async (req, res) => {
  await core.endSession(req, res);
  res.redirect('/admin/login');
});

router.use((req, res, next) => {
  if (req.session?.role !== 'admin') return res.redirect('/admin/login');
  next();
});

router.get('/password', (req, res) => {
  res.send(page(req, 'Change password', `<div class="card narrow">
    <h1>Change password</h1>
    <form method="post">
      <label>Current password <input name="current" type="password" required></label>
      <label>New password <input name="next" type="password" minlength="6" required></label>
      <button class="btn primary">Save</button>
    </form></div>`));
});

router.post('/password', async (req, res) => {
  const a = await db.get('SELECT * FROM admins WHERE id = ?', [req.session.user_id]);
  if (!verifyPassword(String(req.body.current || ''), a.password_hash)) return back(res, '/admin/password', 'Current password is wrong.');
  if (String(req.body.next || '').length < 6) return back(res, '/admin/password', 'New password must be at least 6 characters.');
  await db.run('UPDATE admins SET password_hash = ? WHERE id = ?', [hashPassword(req.body.next), a.id]);
  back(res, '/admin', 'Password changed.');
});

// ---------- tests list ----------
router.get('/', async (req, res) => {
  const tests = await db.all(`
    SELECT t.*,
      (SELECT COUNT(*) FROM questions q WHERE q.test_id = t.id) AS n_questions,
      (SELECT COUNT(*) FROM candidates c WHERE c.test_id = t.id) AS n_candidates,
      (SELECT COUNT(*) FROM candidates c WHERE c.test_id = t.id AND c.status = 'submitted') AS n_submitted
    FROM tests t ORDER BY t.created_at DESC`);

  const rows = tests.map((t) => `<tr>
      <td><a href="/admin/tests/${t.id}"><strong>${esc(t.title)}</strong></a></td>
      <td>${t.n_questions}</td><td>${t.duration_min} min</td>
      <td>${t.n_candidates}</td><td>${t.n_submitted}</td>
      <td>${fmtDate(t.created_at)}</td>
    </tr>`).join('');

  res.send(page(req, 'Tests', `
    <div class="head"><h1>Tests</h1><a class="btn primary" href="/admin/tests/new">+ New test</a></div>
    ${tests.length ? `<table><thead><tr><th>Test</th><th>Questions</th><th>Duration</th><th>Candidates</th><th>Submitted</th><th>Created</th></tr></thead><tbody>${rows}</tbody></table>`
      : `<div class="card empty">No tests yet. <a href="/admin/tests/new">Create your first test</a>.</div>`}`));
});

// ---------- create test ----------
router.get('/tests/new', (req, res) => {
  const sets = builtInSets();
  const setOptions = sets.map((s, i) => `
    <label class="choice"><input type="radio" name="source" value="set:${esc(s.id)}" ${i === 0 ? 'checked' : ''}>
      <span><strong>${esc(s.title)}</strong><br><span class="muted small">${s.questions.length} questions · answer key included</span></span></label>`).join('');

  res.send(page(req, 'New test', `<div class="card">
    <h1>New test</h1>
    <form method="post" action="/admin/tests" enctype="multipart/form-data">
      <label>Title <input name="title" placeholder="Leave empty to use the question set's title"></label>
      <div class="row">
        <label>Duration (minutes) <input name="duration_min" type="number" min="1" max="600" value="30" required></label>
      </div>
      <label>Instructions for candidates (optional)
        <textarea name="description" rows="3" placeholder="Shown before the candidate starts.">Choose the ONE best answer for each question. Each correct answer carries 1 mark; there is no negative marking. The test submits itself automatically when the time runs out.</textarea></label>

      <h3>Questions</h3>
      <div class="choices">
        ${setOptions}
        <label class="choice"><input type="radio" name="source" value="pdf">
          <span><strong>Upload a PDF of questions</strong><br><span class="muted small">Format: "Q1. text" then "A. … B. … C. … D. …". You set the correct answers after import.</span>
          <input type="file" name="pdf" accept="application/pdf,.pdf"></span></label>
        <label class="choice"><input type="radio" name="source" value="blank">
          <span><strong>Start empty</strong><br><span class="muted small">Add questions one by one.</span></span></label>
      </div>
      <button class="btn primary">Create test</button>
    </form></div>`));
});

// Inserts questions after the test's last one, as a single multi-row INSERT.
async function insertQuestions(q, testId, questions) {
  if (!questions.length) return;
  const { p: start } = await q.get('SELECT COALESCE(MAX(position), 0) AS p FROM questions WHERE test_id = ?', [testId]);
  const params = [];
  questions.forEach((qu, i) => {
    const opts = LETTERS.map((_, k) => String(qu.options[k] || '').trim());
    params.push(testId, start + i + 1, qu.section || '', qu.category || '', qu.text, JSON.stringify(opts), LETTERS.includes(qu.answer) ? qu.answer : '');
  });
  await q.run('INSERT INTO questions (test_id, position, section, category, text, options, answer) VALUES '
    + questions.map(() => '(?, ?, ?, ?, ?, ?, ?)').join(', '), params);
}

router.post('/tests', upload.single('pdf'), async (req, res) => {
  const source = String(req.body.source || 'blank');
  let questions = [];
  let title = String(req.body.title || '').trim();

  try {
    if (source.startsWith('set:')) {
      const set = builtInSets().find((s) => s.id === source.slice(4));
      if (!set) return back(res, '/admin/tests/new', 'Unknown question set.');
      questions = set.questions;
      title ||= set.title;
    } else if (source === 'pdf') {
      if (!req.file) return back(res, '/admin/tests/new', 'Please choose a PDF file.');
      questions = await questionsFromPdf(req.file.buffer);
      if (!questions.length) return back(res, '/admin/tests/new', 'No questions found in that PDF. Expected "Q1. …" followed by options "A. …" to "D. …".');
      title ||= req.file.originalname.replace(/\.pdf$/i, '').replace(/[_-]+/g, ' ');
    }
  } catch (e) {
    console.error(e);
    return back(res, '/admin/tests/new', 'Could not read that PDF.');
  }

  const id = await db.tx(async (q) => {
    const r = await q.get('INSERT INTO tests (title, description, duration_min, created_at) VALUES (?, ?, ?, ?) RETURNING id',
      [title || 'Untitled test', String(req.body.description || ''), Math.max(1, parseInt(req.body.duration_min, 10) || 30), Date.now()]);
    await insertQuestions(q, r.id, questions);
    return r.id;
  });

  const missing = questions.filter((q) => !LETTERS.includes(q.answer)).length;
  back(res, `/admin/tests/${id}?tab=questions`,
    `Test created with ${questions.length} questions.` + (missing ? ` ${missing} have no correct answer yet — set them below.` : ''));
});

// ---------- single test ----------
async function loadTest(req, res, next) {
  const t = /^\d+$/.test(req.params.id) && await db.get('SELECT * FROM tests WHERE id = ?', [Number(req.params.id)]);
  if (!t) return res.status(404).send(page(req, 'Not found', '<div class="card">Test not found.</div>'));
  req.test = t;
  next();
}

router.get('/tests/:id', loadTest, async (req, res) => {
  const t = req.test;
  const tab = ['questions', 'candidates', 'results', 'settings'].includes(req.query.tab) ? req.query.tab : 'results';
  await core.expireAllForTest(t);
  const questions = await core.getQuestions(t.id);
  const candidates = await db.all('SELECT * FROM candidates WHERE test_id = ? ORDER BY created_at DESC, id DESC', [t.id]);
  const responses = tab === 'results' ? await core.getResponsesForTest(t.id) : {};
  const noKey = questions.filter((q) => !q.answer).length;

  const tabs = [['results', 'Results'], ['candidates', `Candidates (${candidates.length})`], ['questions', `Questions (${questions.length})`], ['settings', 'Settings']]
    .map(([k, label]) => `<a class="${k === tab ? 'active' : ''}" href="?tab=${k}">${label}</a>`).join('');

  const body = {
    questions: () => questionsTab(t, questions),
    candidates: () => candidatesTab(t, candidates),
    results: () => resultsTab(t, questions, candidates, responses),
    settings: () => settingsTab(t),
  }[tab]();

  res.send(page(req, t.title, `
    <p class="crumbs"><a href="/admin">Tests</a> /</p>
    <div class="head"><h1>${esc(t.title)}</h1><span class="muted">${questions.length} questions · ${t.duration_min} min</span></div>
    ${noKey ? `<div class="flash warn">${noKey} question(s) have no correct answer set and will be scored as wrong. <a href="?tab=questions">Fix in Questions</a>.</div>` : ''}
    <div class="tabs">${tabs}</div>
    ${body}`));
});

function questionForm(t, q) {
  const opt = q?.options || ['', '', '', ''];
  return `<form method="post" action="/admin/tests/${t.id}/questions${q ? '/' + q.id : ''}" class="qform">
    <label>Question <textarea name="text" rows="3" required>${esc(q?.text)}</textarea></label>
    ${LETTERS.map((L, i) => `<label class="optrow"><span>${L}</span><input name="opt${L}" value="${esc(opt[i])}" ${i < 2 ? 'required' : ''} placeholder="Option ${L}${i >= 2 ? ' (optional)' : ''}"></label>`).join('')}
    <div class="row">
      <label>Correct answer <select name="answer">${['', ...LETTERS].map((L) => `<option value="${L}" ${q?.answer === L ? 'selected' : ''}>${L || '— not set —'}</option>`).join('')}</select></label>
      <label>Category <input name="category" value="${esc(q?.category)}" placeholder="e.g. IQ, EQ, Situational" list="cats"></label>
      <label>Section <input name="section" value="${esc(q?.section)}" placeholder="optional"></label>
    </div>
    <datalist id="cats"><option>IQ</option><option>EQ</option><option>Situational</option><option>Behavioural</option></datalist>
    <button class="btn primary">${q ? 'Save question' : 'Add question'}</button>
    ${q ? `<a class="btn" href="/admin/tests/${t.id}?tab=questions#q${q.id}">Cancel</a>` : ''}
  </form>`;
}

function questionsTab(t, questions) {
  let lastSection = null;
  const list = questions.map((q, i) => {
    const sec = q.section && q.section !== lastSection ? `<h3 class="section">${esc(q.section)}</h3>` : '';
    lastSection = q.section;
    return `${sec}<div class="q card" id="q${q.id}">
      <div class="qhead">
        <span class="qnum">Q${i + 1}</span>
        ${q.category ? `<span class="tag">${esc(q.category)}</span>` : ''}
        <span class="spacer"></span>
        <a class="btn small" href="/admin/tests/${t.id}/questions/${q.id}/edit">Edit</a>
        <form method="post" action="/admin/tests/${t.id}/questions/${q.id}/delete" onsubmit="return confirm('Delete this question?')"><button class="btn small danger">Delete</button></form>
      </div>
      <p>${esc(q.text)}</p>
      <ol class="opts">${q.options.map((o, k) => o ? `<li class="${q.answer === LETTERS[k] ? 'correct' : ''}"><b>${LETTERS[k]}.</b> ${esc(o)}${q.answer === LETTERS[k] ? ' <span class="badge ok">correct</span>' : ''}</li>` : '').join('')}</ol>
      ${q.answer ? '' : `<form method="post" action="/admin/tests/${t.id}/questions/${q.id}/answer" class="inline">
        <span class="warn-text">No correct answer set:</span>
        ${q.options.map((o, k) => o ? `<button class="btn small" name="answer" value="${LETTERS[k]}">${LETTERS[k]}</button>` : '').join('')}</form>`}
    </div>`;
  }).join('');

  return `${list || '<div class="card empty">No questions yet.</div>'}
    <div class="card"><h2>Add a question</h2>${questionForm(t)}</div>
    <div class="card"><h2>Import questions from a PDF</h2>
      <p class="muted small">Questions are added to the end of this test. Expected format: "Q1. text", optional category line (IQ / EQ / Situational / Behavioural), then "A. …" to "D. …". A line like "Answer: B" sets the correct answer.</p>
      <form method="post" action="/admin/tests/${t.id}/import-pdf" enctype="multipart/form-data" class="inline">
        <input type="file" name="pdf" accept="application/pdf,.pdf" required>
        <button class="btn">Import</button>
      </form></div>`;
}

function candidatesTab(t, candidates) {
  const rows = candidates.map((c) => `<tr>
    <td><strong>${esc(c.name)}</strong><br><span class="muted small">${esc(c.email)}${c.phone ? ' · ' + esc(c.phone) : ''}</span></td>
    <td><code class="code">${esc(c.access_code)}</code></td>
    <td>${statusBadge(c.status)}</td>
    <td class="actions">
      ${c.status !== 'not_started' ? `<form method="post" action="/admin/candidates/${c.id}/reset" onsubmit="return confirm('Erase this candidate\\'s answers and let them take the test again?')"><button class="btn small">Reset attempt</button></form>` : ''}
      <form method="post" action="/admin/candidates/${c.id}/delete" onsubmit="return confirm('Remove this candidate and their answers?')"><button class="btn small danger">Remove</button></form>
    </td></tr>`).join('');

  return `<div class="card">
      <h2>Add candidates</h2>
      <form method="post" action="/admin/tests/${t.id}/candidates">
        <div class="row">
          <label>Name <input name="name"></label>
          <label>Email <input name="email" type="email"></label>
          <label>Phone <input name="phone"></label>
        </div>
        <details><summary>Add many at once</summary>
          <label>One candidate per line: <code>Name, Email, Phone</code> (phone optional)
          <textarea name="bulk" rows="5" placeholder="Priya Sharma, priya@example.com, 9876543210&#10;Rahul Verma, rahul@example.com"></textarea></label>
        </details>
        <button class="btn primary">Add</button>
      </form>
      <p class="muted small">Each candidate gets an access code. Share the site link, their email and the code — they log in at the candidate login page.</p>
    </div>
    ${candidates.length ? `<table><thead><tr><th>Candidate</th><th>Access code</th><th>Status</th><th></th></tr></thead><tbody>${rows}</tbody></table>` : ''}`;
}

function resultsTab(t, questions, candidates, responses) {
  const cats = [...new Set(questions.map((q) => q.category || 'General'))];
  const rows = candidates.map((c) => {
    const s = core.scoreCandidate(questions, responses[c.id]);
    const done = c.status === 'submitted';
    return `<tr>
      <td><a href="/admin/candidates/${c.id}"><strong>${esc(c.name)}</strong></a><br><span class="muted small">${esc(c.email)}</span></td>
      <td>${statusBadge(c.status)}</td>
      <td>${c.status === 'not_started' ? '—' : `<strong>${s.score}</strong> / ${s.total} <span class="muted">(${s.percent}%)</span>`}</td>
      ${cats.length > 1 ? `<td class="small">${c.status === 'not_started' ? '—' : cats.map((k) => `${esc(k)} ${s.byCategory[k]?.score ?? 0}/${s.byCategory[k]?.total ?? 0}`).join('<br>')}</td>` : ''}
      <td>${s.answered}/${s.total}</td>
      <td class="small">${fmtDate(c.submitted_at)}</td>
      <td class="small">${done ? fmtDuration(c.submitted_at - c.started_at) : '—'}</td>
    </tr>`;
  }).join('');

  return `<div class="head">
      <span class="muted">Click a candidate to see each answer.</span>
      <a class="btn primary" href="/admin/tests/${t.id}/report.csv">Download report (CSV / Excel)</a>
    </div>
    ${candidates.length ? `<table><thead><tr><th>Candidate</th><th>Status</th><th>Score</th>${cats.length > 1 ? '<th>By category</th>' : ''}<th>Answered</th><th>Submitted</th><th>Time taken</th></tr></thead><tbody>${rows}</tbody></table>`
      : `<div class="card empty">No candidates yet. <a href="?tab=candidates">Add candidates</a>.</div>`}`;
}

function settingsTab(t) {
  return `<div class="card"><h2>Test settings</h2>
    <form method="post" action="/admin/tests/${t.id}/settings">
      <label>Title <input name="title" value="${esc(t.title)}" required></label>
      <label>Duration (minutes) <input name="duration_min" type="number" min="1" max="600" value="${t.duration_min}" required></label>
      <label>Instructions for candidates <textarea name="description" rows="4">${esc(t.description)}</textarea></label>
      <button class="btn primary">Save</button>
    </form></div>
    <div class="card"><h2>Delete test</h2>
      <p class="muted">Deletes the test, its questions, candidates and all their answers. This cannot be undone.</p>
      <form method="post" action="/admin/tests/${t.id}/delete" onsubmit="return confirm('Delete this test and ALL its results permanently?')"><button class="btn danger">Delete test</button></form>
    </div>`;
}

router.post('/tests/:id/settings', loadTest, async (req, res) => {
  await db.run('UPDATE tests SET title = ?, duration_min = ?, description = ? WHERE id = ?', [
    String(req.body.title || '').trim() || 'Untitled test', Math.max(1, parseInt(req.body.duration_min, 10) || 30), String(req.body.description || ''), req.test.id]);
  back(res, `/admin/tests/${req.test.id}?tab=settings`, 'Saved.');
});

router.post('/tests/:id/delete', loadTest, async (req, res) => {
  await db.run('DELETE FROM tests WHERE id = ?', [req.test.id]);
  back(res, '/admin', 'Test deleted.');
});

// ---------- questions ----------
function readQuestionForm(body) {
  const options = LETTERS.map((L) => String(body['opt' + L] || '').trim());
  // Keep filled options contiguous (A, B, C…).
  const filled = options.filter(Boolean);
  let answer = LETTERS.includes(body.answer) ? body.answer : '';
  if (answer) {
    const idx = filled.indexOf(options[LETTERS.indexOf(answer)]);
    answer = idx >= 0 ? LETTERS[idx] : '';
  }
  return {
    text: String(body.text || '').trim(),
    options: [...filled, '', '', '', ''].slice(0, 4),
    answer,
    category: String(body.category || '').trim(),
    section: String(body.section || '').trim(),
  };
}

router.post('/tests/:id/questions', loadTest, async (req, res) => {
  const q = readQuestionForm(req.body);
  if (!q.text || q.options.filter(Boolean).length < 2) return back(res, `/admin/tests/${req.test.id}?tab=questions`, 'A question needs text and at least two options.');
  await insertQuestions(db, req.test.id, [q]);
  back(res, `/admin/tests/${req.test.id}?tab=questions`, 'Question added.');
});

async function loadQuestion(req, res, next) {
  const q = /^\d+$/.test(req.params.qid) && await db.get('SELECT * FROM questions WHERE id = ? AND test_id = ?', [Number(req.params.qid), req.test.id]);
  if (!q) return res.status(404).send(page(req, 'Not found', '<div class="card">Question not found.</div>'));
  req.question = { ...q, options: JSON.parse(q.options) };
  next();
}

router.get('/tests/:id/questions/:qid/edit', loadTest, loadQuestion, (req, res) => {
  res.send(page(req, 'Edit question', `<p class="crumbs"><a href="/admin">Tests</a> / <a href="/admin/tests/${req.test.id}?tab=questions">${esc(req.test.title)}</a> /</p>
    <div class="card"><h1>Edit question</h1>${questionForm(req.test, req.question)}</div>`));
});

router.post('/tests/:id/questions/:qid', loadTest, loadQuestion, async (req, res) => {
  const q = readQuestionForm(req.body);
  if (!q.text || q.options.filter(Boolean).length < 2) return back(res, `/admin/tests/${req.test.id}/questions/${req.question.id}/edit`, 'A question needs text and at least two options.');
  await db.run('UPDATE questions SET text = ?, options = ?, answer = ?, category = ?, section = ? WHERE id = ?',
    [q.text, JSON.stringify(q.options), q.answer, q.category, q.section, req.question.id]);
  res.redirect(`/admin/tests/${req.test.id}?tab=questions&msg=Saved.#q${req.question.id}`);
});

router.post('/tests/:id/questions/:qid/answer', loadTest, loadQuestion, async (req, res) => {
  const L = String(req.body.answer || '');
  if (LETTERS.includes(L) && req.question.options[LETTERS.indexOf(L)]) {
    await db.run('UPDATE questions SET answer = ? WHERE id = ?', [L, req.question.id]);
  }
  res.redirect(`/admin/tests/${req.test.id}?tab=questions#q${req.question.id}`);
});

router.post('/tests/:id/questions/:qid/delete', loadTest, loadQuestion, async (req, res) => {
  await db.run('DELETE FROM questions WHERE id = ?', [req.question.id]);
  back(res, `/admin/tests/${req.test.id}?tab=questions`, 'Question deleted.');
});

router.post('/tests/:id/import-pdf', loadTest, upload.single('pdf'), async (req, res) => {
  const url = `/admin/tests/${req.test.id}?tab=questions`;
  if (!req.file) return back(res, url, 'Please choose a PDF file.');
  try {
    const qs = await questionsFromPdf(req.file.buffer);
    if (!qs.length) return back(res, url, 'No questions found in that PDF.');
    await db.tx((q) => insertQuestions(q, req.test.id, qs));
    back(res, url, `Imported ${qs.length} questions.`);
  } catch (e) {
    console.error(e);
    back(res, url, 'Could not read that PDF.');
  }
});

// ---------- candidates ----------
router.post('/tests/:id/candidates', loadTest, async (req, res) => {
  const people = [];
  if (String(req.body.name || '').trim() || String(req.body.email || '').trim()) {
    people.push([req.body.name, req.body.email, req.body.phone]);
  }
  for (const line of String(req.body.bulk || '').split(/\r?\n/)) {
    if (line.trim()) people.push(line.split(/[,\t;]/));
  }
  const url = `/admin/tests/${req.test.id}?tab=candidates`;
  const bad = [];
  let added = 0;
  await db.tx(async (q) => {
    for (const [name = '', email = '', phone = ''] of people) {
      const n = name.trim(), e = email.trim().toLowerCase();
      if (!n || !/^\S+@\S+\.\S+$/.test(e)) { bad.push(n || e || '(blank)'); continue; }
      await q.run('INSERT INTO candidates (test_id, name, email, phone, access_code, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        [req.test.id, n, e, phone.trim(), await core.newAccessCode(q), Date.now()]);
      added++;
    }
  });
  back(res, url, `Added ${added} candidate(s).` + (bad.length ? ` Skipped (need a name and valid email): ${bad.join(', ')}` : ''));
});

async function loadCandidate(req, res, next) {
  const c = /^\d+$/.test(req.params.cid) && await db.get('SELECT * FROM candidates WHERE id = ?', [Number(req.params.cid)]);
  if (!c) return res.status(404).send(page(req, 'Not found', '<div class="card">Candidate not found.</div>'));
  req.candidate = c;
  req.test = await db.get('SELECT * FROM tests WHERE id = ?', [c.test_id]);
  next();
}

router.post('/candidates/:cid/delete', loadCandidate, async (req, res) => {
  await db.run('DELETE FROM candidates WHERE id = ?', [req.candidate.id]);
  back(res, `/admin/tests/${req.test.id}?tab=candidates`, 'Candidate removed.');
});

router.post('/candidates/:cid/reset', loadCandidate, async (req, res) => {
  await db.tx(async (q) => {
    await q.run('DELETE FROM responses WHERE candidate_id = ?', [req.candidate.id]);
    await q.run("UPDATE candidates SET status = 'not_started', started_at = NULL, submitted_at = NULL WHERE id = ?", [req.candidate.id]);
  });
  back(res, `/admin/tests/${req.test.id}?tab=candidates`, `Attempt reset for ${req.candidate.name}.`);
});

router.get('/candidates/:cid', loadCandidate, async (req, res) => {
  const t = req.test;
  const c = await core.expireIfNeeded(req.candidate, t);
  const questions = await core.getQuestions(t.id);
  const resp = await core.getResponses(c.id);
  const s = core.scoreCandidate(questions, resp);

  const items = questions.map((q, i) => {
    const given = resp[q.id];
    const ok = given && given === q.answer;
    return `<div class="q card ${given ? (ok ? 'is-right' : 'is-wrong') : 'is-skipped'}">
      <div class="qhead"><span class="qnum">Q${i + 1}</span>${q.category ? `<span class="tag">${esc(q.category)}</span>` : ''}<span class="spacer"></span>
        ${given ? (ok ? '<span class="badge ok">Correct</span>' : '<span class="badge bad">Wrong</span>') : '<span class="badge muted">Not answered</span>'}</div>
      <p>${esc(q.text)}</p>
      <ol class="opts">${q.options.map((o, k) => {
        if (!o) return '';
        const L = LETTERS[k];
        const cls = [L === q.answer ? 'correct' : '', L === given && L !== q.answer ? 'chosen-wrong' : ''].join(' ');
        return `<li class="${cls}"><b>${L}.</b> ${esc(o)}${L === given ? ' <em>← candidate\'s answer</em>' : ''}</li>`;
      }).join('')}</ol>
    </div>`;
  }).join('');

  const catRows = Object.entries(s.byCategory).map(([k, v]) => `<tr><td>${esc(k)}</td><td>${v.score} / ${v.total}</td><td>${v.total ? Math.round((v.score / v.total) * 100) : 0}%</td></tr>`).join('');

  res.send(page(req, c.name, `
    <p class="crumbs noprint"><a href="/admin">Tests</a> / <a href="/admin/tests/${t.id}">${esc(t.title)}</a> /</p>
    <div class="head"><h1>${esc(c.name)}</h1><button class="btn noprint" onclick="print()">Print / Save as PDF</button></div>
    <div class="card summary">
      <div><span class="muted small">Test</span><br>${esc(t.title)}</div>
      <div><span class="muted small">Email</span><br>${esc(c.email)}${c.phone ? '<br>' + esc(c.phone) : ''}</div>
      <div><span class="muted small">Status</span><br>${statusBadge(c.status)}</div>
      <div><span class="muted small">Score</span><br><span class="big">${s.score} / ${s.total}</span> (${s.percent}%)</div>
      <div><span class="muted small">Started · Submitted</span><br>${fmtDate(c.started_at)}<br>${fmtDate(c.submitted_at)}</div>
      <div><span class="muted small">Time taken</span><br>${c.submitted_at ? fmtDuration(c.submitted_at - c.started_at) : '—'}</div>
    </div>
    ${Object.keys(s.byCategory).length > 1 ? `<table class="compact"><thead><tr><th>Category</th><th>Score</th><th>%</th></tr></thead><tbody>${catRows}</tbody></table>` : ''}
    ${items}`));
});

// ---------- CSV report ----------
const csvCell = (v) => {
  let s = String(v ?? '');
  if (/^[=+\-@]/.test(s)) s = "'" + s; // stop spreadsheet formula injection
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

router.get('/tests/:id/report.csv', loadTest, async (req, res) => {
  const t = req.test;
  await core.expireAllForTest(t);
  const questions = await core.getQuestions(t.id);
  const allResponses = await core.getResponsesForTest(t.id);
  const cats = [...new Set(questions.map((q) => q.category || 'General'))];
  const candidates = await db.all('SELECT * FROM candidates WHERE test_id = ? ORDER BY name', [t.id]);
  const iso = (ms) => (ms ? new Date(ms).toLocaleString('en-IN') : '');

  const header = ['Name', 'Email', 'Phone', 'Access code', 'Status', 'Started', 'Submitted', 'Time taken (min)', 'Score', 'Total', 'Percent',
    ...(cats.length > 1 ? cats.map((k) => `${k} score`) : []), ...questions.map((_, i) => `Q${i + 1}`)];
  const keyRow = ['ANSWER KEY', '', '', '', '', '', '', '', '', '', '', ...(cats.length > 1 ? cats.map(() => '') : []), ...questions.map((q) => q.answer || '?')];

  const rows = candidates.map((c) => {
    const resp = allResponses[c.id] || {};
    const s = core.scoreCandidate(questions, resp);
    const started = c.status !== 'not_started';
    return [c.name, c.email, c.phone, c.access_code, c.status.replace('_', ' '), iso(c.started_at), iso(c.submitted_at),
      c.submitted_at ? ((c.submitted_at - c.started_at) / 60000).toFixed(1) : '',
      started ? s.score : '', s.total, started ? s.percent + '%' : '',
      ...(cats.length > 1 ? cats.map((k) => (started ? `${s.byCategory[k].score}/${s.byCategory[k].total}` : '')) : []),
      ...questions.map((q) => resp[q.id] || '')];
  });

  const csv = '﻿' + [header, keyRow, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
  const fname = t.title.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '_') || 'report';
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${fname}_results.csv"`);
  res.send(csv);
});

module.exports = router;
