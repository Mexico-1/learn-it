// Merge per-lesson enrichment JSON files into js/lessons.js.
// Run with: node tools/merge_enrichment.cjs
// Input files live in tools/enrichment/ and persist with the app.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const app = path.dirname(__dirname);
const lessonsPath = path.join(app, 'js', 'lessons.js');
const enrichDir = path.join(app, 'tools', 'enrichment');
const files = ['enrich_u1u2.json', 'enrich_u4u5.json', 'enrich_u6u7u8.json'];

const ctx = { window: {} };
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(lessonsPath, 'utf8') + '\nthis.__L = LESSONS;', ctx);
const lessons = ctx.__L;

const enrich = {};
for (const f of files) {
  const p = path.join(enrichDir, f);
  if (!fs.existsSync(p)) throw new Error('missing enrichment file: ' + p);
  Object.assign(enrich, JSON.parse(fs.readFileSync(p, 'utf8')));
}

const problems = [];
let merged = 0;

for (const l of lessons) {
  const e = enrich[l.id];
  if (!e) { problems.push(l.id + ': no enrichment'); continue; }
  const need = {
    sections: 2, examples: 2, vocab: 2, quiz: 2, steps: 3
  };
  for (const [k, n] of Object.entries(need)) {
    if (!Array.isArray(e[k]) || e[k].length !== n) problems.push(`${l.id}: ${k} must have ${n} items (got ${(e[k] || []).length})`);
  }
  if (!Array.isArray(e.tips) || e.tips.length < 1) problems.push(l.id + ': tips missing');
  if (problems.some(p => p.startsWith(l.id + ':'))) continue;

  // vocab terms must be new
  const oldTerms = new Set((l.vocab || []).map(v => v.term));
  for (const v of e.vocab) {
    if (oldTerms.has(v.term)) problems.push(`${l.id}: duplicate vocab term ${v.term}`);
    if (!v.def) problems.push(`${l.id}: empty vocab def ${v.term}`);
  }
  // quiz answer indexes valid and why contains the correct option
  for (const q of e.quiz) {
    if (!Array.isArray(q.options) || q.options.length !== 3) problems.push(`${l.id}: quiz must have 3 options`);
    if (!(q.answer >= 0 && q.answer <= 2)) problems.push(`${l.id}: bad quiz answer index`);
    const correct = q.options && q.options[q.answer];
    if (correct && !String(q.why || '').includes(correct)) problems.push(`${l.id}: quiz why missing correct option text`);
  }
  if (problems.some(p => p.startsWith(l.id + ':'))) continue;

  l.sections = (l.sections || []).concat(e.sections);
  l.examples = e.examples;
  l.vocab = (l.vocab || []).concat(e.vocab);
  l.quiz = (l.quiz || []).concat(e.quiz);
  l.tips = e.tips;
  (e.steps || []).forEach((s, i) => {
    if (l.steps[i]) {
      l.steps[i].why = s.why;
      l.steps[i].example = s.example;
    }
  });
  l.flashcards = l.vocab.map(v => ({ front: v.term, back: v.def }));
  l.minutes = Math.min(18, (l.minutes || 8) + 3);
  merged++;
}

if (problems.length) {
  console.error('PROBLEMS:\n' + problems.join('\n'));
  process.exit(1);
}
if (merged !== lessons.length) throw new Error(`merged ${merged} of ${lessons.length}`);

// Duplicate long-string audit within each lesson.
let dupLessons = 0;
for (const l of lessons) {
  const seen = new Map();
  const walk = (v, p) => {
    if (typeof v === 'string') {
      const k = v.trim();
      if (k.length > 40) { if (!seen.has(k)) seen.set(k, []); seen.get(k).push(p); }
    } else if (Array.isArray(v)) v.forEach((x, i) => walk(x, p + '[' + i + ']'));
    else if (v && typeof v === 'object') Object.entries(v).forEach(([k, x]) => walk(x, p + '.' + k));
  };
  walk(l, l.id);
  const d = [...seen.values()].filter(a => a.length > 1);
  if (d.length) { dupLessons++; console.log('DUP', l.id, d.slice(0, 2).map(a => a.join(' / '))); }
}

fs.writeFileSync(lessonsPath, '/* Lessons data - المنهج الجديد 2025/2026 (موسّع بأمثلة واقعية) */\nconst LESSONS = ' + JSON.stringify(lessons, null, 2) + ';\n', 'utf8');
console.log('merged lessons:', merged);
console.log('lessons with duplicate long strings:', dupLessons);
console.log('sections/quiz/vocab sample:', lessons[0].sections.length, lessons[0].quiz.length, lessons[0].vocab.length);
