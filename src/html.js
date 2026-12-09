const esc = (v) =>
  String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const LETTERS = ['A', 'B', 'C', 'D'];

function fmtDate(ms) {
  if (!ms) return '—';
  return new Date(ms).toLocaleString('en-IN', {
    day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

function fmtDuration(ms) {
  if (ms == null || ms < 0) return '—';
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
}

const STATUS = {
  not_started: ['Not started', 'muted'],
  in_progress: ['In progress', 'warn'],
  submitted: ['Submitted', 'ok'],
};
const statusBadge = (s) => {
  const [label, cls] = STATUS[s] || [s, 'muted'];
  return `<span class="badge ${cls}">${label}</span>`;
};

function layout({ title, body, nav = '', flash = '', bodyClass = '' }) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · Assessment</title>
<link rel="stylesheet" href="/style.css">
</head>
<body class="${bodyClass}">
<header class="topbar"><div class="wrap">
  <a class="brand" href="/">Candidate Assessment</a>
  <nav>${nav}</nav>
</div></header>
<main class="wrap">
${flash ? `<div class="flash">${esc(flash)}</div>` : ''}
${body}
</main>
</body>
</html>`;
}

module.exports = { esc, layout, fmtDate, fmtDuration, statusBadge, LETTERS };
