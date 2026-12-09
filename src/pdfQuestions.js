// Extracts multiple-choice questions from a PDF.
// Expected layout (one item per line):
//   Section heading (optional)
//   Q1. Question text that may wrap
//   onto several lines
//   IQ | EQ | Situational | Behavioural   (optional category tag)
//   A. option   B. option   C. option   D. option   (options may wrap)
import { createRequire } from 'node:module';
import DOMMatrixPolyfill from '@thednp/dommatrix';

// pdf-parse is loaded lazily (it is large and only needed for uploads), and as its CommonJS build:
// that build carries its own copy of pdf.js and the worker file, so it needs no other packages.
const loadPdfParse = () => createRequire(import.meta.url)('pdf-parse');

const CATEGORIES = ['IQ', 'EQ', 'Situational', 'Behavioural', 'Behavioral'];
const NOISE = [
  /^your answer/i,
  /^--\s*\d+\s*of\s*\d+\s*--$/,
  /\|\s*page\s*\d+\s*$/i,
  /^page\s*\d+(\s*of\s*\d+)?$/i,
];

async function pdfToText(buffer) {
  // pdf.js needs DOMMatrix, which Node lacks; a pure-JS polyfill avoids shipping a native canvas module.
  globalThis.DOMMatrix ??= DOMMatrixPolyfill;
  const { PDFParse } = loadPdfParse();
  const parser = new PDFParse({ data: buffer });
  try {
    const r = await parser.getText();
    return r.text;
  } finally {
    await parser.destroy().catch(() => {});
  }
}

function parseQuestions(text) {
  const lines = text.split(/\r?\n/).map((l) => l.replace(/\s+/g, ' ').trim());
  const questions = [];
  let section = '';
  let q = null;
  let lastOpt = null; // index of the option currently being written

  const push = () => {
    if (q && q.options.filter(Boolean).length >= 2) {
      q.text = q.text.trim();
      q.options = q.options.map((o) => (o || '').trim());
      questions.push(q);
    }
    q = null;
    lastOpt = null;
  };

  for (const line of lines) {
    if (!line || NOISE.some((re) => re.test(line))) continue;

    const qm = line.match(/^Q(?:uestion)?\s*(\d+)\s*[.):]\s*(.*)$/i);
    if (qm) {
      push();
      q = { section, category: '', text: qm[2], options: ['', '', '', ''], answer: '' };
      continue;
    }
    if (!q) {
      // Before the first question, or between questions: a short title-like line is a section.
      if (questions.length || /&|^[A-Z][a-z]/.test(line)) section = line.length < 80 ? line : section;
      continue;
    }

    const om = line.match(/^\(?([A-Da-d])[.)]\s+(.*)$/);
    if (om) {
      lastOpt = om[1].toUpperCase().charCodeAt(0) - 65;
      q.options[lastOpt] = om[2];
      continue;
    }
    const am = line.match(/^(?:correct\s+)?answer\s*[:\-]\s*\(?([A-D])\)?/i);
    if (am) {
      q.answer = am[1].toUpperCase();
      continue;
    }

    if (lastOpt === null) {
      if (CATEGORIES.includes(line)) q.category = line === 'Behavioral' ? 'Behavioural' : line;
      else q.text += ' ' + line;
      continue;
    }
    // After options: lowercase start = wrapped option text, otherwise a new section heading.
    if (/^[a-z0-9(—–-]/.test(line)) {
      q.options[lastOpt] += ' ' + line;
    } else {
      push();
      section = line;
    }
  }
  push();
  return questions;
}

async function questionsFromPdf(buffer) {
  return parseQuestions(await pdfToText(buffer));
}

export { questionsFromPdf, parseQuestions, pdfToText };
