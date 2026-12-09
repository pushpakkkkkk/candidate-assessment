// Exam screen: one question at a time, question grid, autosave, mark for review, timer.
// Without JavaScript the page still works: every question shows and the form submits normally.
(function () {
  var form = document.getElementById('exam');
  if (!form) return;
  document.body.classList.add('js');

  var questions = Array.prototype.slice.call(form.querySelectorAll('.question'));
  var cells = Array.prototype.slice.call(form.querySelectorAll('.grid .cell'));
  var total = questions.length;
  var deadline = Date.now() + Number(form.dataset.remaining);
  var storeKey = form.dataset.key;
  var saveEl = document.getElementById('save');
  var timerEl = document.getElementById('timer');
  var dialog = document.getElementById('confirm');
  var reviewBtn = document.getElementById('review');
  var submitting = false;

  // Marked-for-review flags and the last viewed question live in this browser only.
  var state = {};
  try { state = JSON.parse(localStorage.getItem(storeKey)) || {}; } catch (e) { state = {}; }
  state.marked = state.marked || {};
  function persist() { try { localStorage.setItem(storeKey, JSON.stringify(state)); } catch (e) { /* private mode */ } }

  var current = Math.min(Math.max(Number(state.current) || 0, 0), total - 1);
  var hashIndex = /^#q-(\d+)$/.exec(location.hash);
  if (hashIndex) current = Math.min(Math.max(Number(hashIndex[1]) - 1, 0), total - 1);

  function chosen(i) { return questions[i].querySelector('input[type=radio]:checked'); }

  function render() {
    questions.forEach(function (q, i) { q.hidden = i !== current; });
    cells.forEach(function (cell, i) {
      cell.classList.toggle('answered', !!chosen(i));
      cell.classList.toggle('marked', !!state.marked[i]);
      cell.classList.toggle('current', i === current);
      if (i === current) cell.setAttribute('aria-current', 'step'); else cell.removeAttribute('aria-current');
    });
    var count = cells.filter(function (c) { return c.classList.contains('answered'); }).length;
    document.getElementById('answered-count').textContent = count + ' of ' + total + ' answered';
    document.getElementById('prev').disabled = current === 0;
    var last = current === total - 1;
    document.getElementById('next').textContent = last ? 'Review and submit' : 'Save & next';
    document.getElementById('clear').disabled = !chosen(current);
    reviewBtn.setAttribute('aria-pressed', state.marked[current] ? 'true' : 'false');
    reviewBtn.textContent = state.marked[current] ? 'Marked for review' : 'Mark for review';
  }

  function go(i) {
    if (i < 0 || i >= total) return;
    current = i;
    state.current = i;
    persist();
    history.replaceState(null, '', '#q-' + (i + 1));
    render();
    window.scrollTo({ top: 0 });
    var heading = questions[i].querySelector('.q-text');
    if (heading) { heading.setAttribute('tabindex', '-1'); heading.focus({ preventScroll: true }); }
  }

  // ---- saving answers ----
  var pending = 0;
  function setSave(text, bad) { saveEl.textContent = text; saveEl.classList.toggle('bad', !!bad); }
  function save(qid, answer) {
    pending++;
    setSave('Saving…');
    return fetch('/test/answer', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ questionId: Number(qid), answer: answer }),
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        pending--;
        if (r.ok) { if (!pending) setSave('All answers saved'); return; }
        if (j.closed) { location.href = '/test'; return; }
        setSave(j.error || 'Not saved. Check your connection.', true);
      });
    }).catch(function () { pending--; setSave('Not saved. Check your connection.', true); });
  }

  form.addEventListener('change', function (e) {
    if (e.target.type !== 'radio') return;
    save(e.target.closest('.question').dataset.qid, e.target.value);
    render();
  });

  // ---- navigation ----
  document.getElementById('prev').addEventListener('click', function () { go(current - 1); });
  document.getElementById('next').addEventListener('click', function () {
    if (current === total - 1) openConfirm(); else go(current + 1);
  });
  reviewBtn.addEventListener('click', function () {
    if (state.marked[current]) delete state.marked[current]; else state.marked[current] = true;
    persist();
    render();
  });
  document.getElementById('clear').addEventListener('click', function () {
    var input = chosen(current);
    if (!input) return;
    input.checked = false;
    save(questions[current].dataset.qid, '');
    render();
  });
  cells.forEach(function (cell, i) {
    cell.addEventListener('click', function (e) { e.preventDefault(); go(i); });
  });

  document.addEventListener('keydown', function (e) {
    if (e.ctrlKey || e.metaKey || e.altKey || (dialog && dialog.open)) return;
    if (e.target.matches && e.target.matches('input[type=text], textarea')) return;
    var key = e.key.toUpperCase();
    if (['A', 'B', 'C', 'D'].indexOf(key) >= 0) {
      var input = questions[current].querySelector('input[value="' + key + '"]');
      if (input && !input.checked) { input.checked = true; input.dispatchEvent(new Event('change', { bubbles: true })); }
    } else if (e.key === 'ArrowRight' && e.target.type !== 'radio') { go(current + 1); }
    else if (e.key === 'ArrowLeft' && e.target.type !== 'radio') { go(current - 1); }
  });

  // ---- submitting ----
  function openConfirm() {
    var answered = cells.filter(function (c) { return c.classList.contains('answered'); }).length;
    var marked = Object.keys(state.marked).length;
    var parts = ['You have answered ' + answered + ' of ' + total + ' questions.'];
    if (total - answered) parts.push((total - answered) + ' ' + (total - answered === 1 ? 'is' : 'are') + ' not answered.');
    if (marked) parts.push(marked + ' ' + (marked === 1 ? 'is' : 'are') + ' marked for review.');
    document.getElementById('confirm-summary').textContent = parts.join(' ');
    if (dialog.showModal) dialog.showModal(); else if (confirm(parts.join(' ') + ' Submit now?')) finish();
  }
  function finish() {
    if (submitting) return;
    submitting = true;
    try { localStorage.removeItem(storeKey); } catch (e) { /* ignore */ }
    form.submit();
  }
  document.getElementById('finish').addEventListener('click', openConfirm);
  document.getElementById('cancel-submit').addEventListener('click', function () { dialog.close(); });
  form.addEventListener('submit', function (e) {
    e.preventDefault();
    finish();
  });

  // ---- timer ----
  function tick() {
    var ms = deadline - Date.now();
    if (ms <= 0) {
      timerEl.textContent = '0:00';
      if (dialog.open) dialog.close();
      document.getElementById('timeup').hidden = false;
      finish();
      return;
    }
    var s = Math.ceil(ms / 1000);
    var h = Math.floor(s / 3600);
    var m = Math.floor((s % 3600) / 60);
    var sec = String(s % 60).padStart(2, '0');
    timerEl.textContent = (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + sec;
    timerEl.classList.toggle('low', s <= 300);
    timerEl.setAttribute('aria-label', 'Time left: ' + Math.ceil(s / 60) + ' minutes');
    setTimeout(tick, 250);
  }

  render();
  tick();
})();
