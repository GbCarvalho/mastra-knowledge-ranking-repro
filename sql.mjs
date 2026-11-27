// The proposed order as one LibSQL query, next to the shipped one (the libsql adapter's searchPages ORDER BY, page half,
// scope filters left out on both sides). Checks that the SQL returns the same top 10 as proposed-order.mjs, then times
// both per query on Mastra's docs:
//   node sql.mjs queries-synthetic.json queries-real-graded.json [--pages other-corpus.jsonl]
// (--pages: one JSON page per line, { path, name, description, body }, instead of the docs)
// Pages are stored with lowercase copies of name, description and body (ln, ld, lb) and the body length (bl), which the
// non-ASCII case fix needs anyway; "shipped" lowercases at query time, as the adapter does today.
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createClient } from '@libsql/client'
import { canonicalKnowledgeName } from '@mastra/core/knowledge'
import { pages as docs } from './load-docs.mjs'
import { proposedScorer, queryWords, K1, B } from './proposed-order.mjs'

const argv = process.argv.slice(2), pagesArg = argv.indexOf('--pages')
const pages = pagesArg < 0 ? docs : readFileSync(argv[pagesArg + 1], 'utf8').trim().split('\n').map((l) => JSON.parse(l)).map((p) => ({ slug: p.path, name: p.name, description: p.description ?? '', body: p.body }))
const queries = argv.filter((_, i) => pagesArg < 0 || (i !== pagesArg && i !== pagesArg + 1)).flatMap((f) => JSON.parse(readFileSync(f, 'utf8'))).filter((q) => !q.duplicateOf).map((q) => q.query.replace(/["`“”]/g, ' ').trim())
const todayWords = (q) => [...new Set(q.toLowerCase().split(/\s+/).filter(Boolean))].slice(0, 16)
const phraseOf = (q) => q.toLowerCase().replace(/\s+/g, ' ')
const esc = (w) => w.replace(/[=%_]/g, (c) => `=${c}`)

// shipped: words matched, then points, then newest (idx stands in for updatedAt)
function shipped(q, stored) {
  const ws = todayWords(q), likes = ws.map((w) => `%${esc(w)}%`)
  const col = (c) => (stored ? { name: 'ln', description: 'ld', body: 'lb' }[c] : `lower(COALESCE(${c}, ''))`)
  const like = (c) => `${col(c)} LIKE ? ESCAPE '='`
  const any = `(${like('name')} OR ${like('description')} OR ${like('body')})`
  const match = ws.map(() => any).join(' OR ')
  const score = ws.map(() => `(CASE WHEN ${like('name')} THEN 3 WHEN ${like('description')} THEN 2 WHEN ${like('body')} THEN 1 ELSE 0 END)`).join(' + ')
  const count = ws.map(() => `(CASE WHEN ${any} THEN 1 ELSE 0 END)`).join(' + ')
  const triple = likes.flatMap((l) => [l, l, l])
  return { sql: `SELECT id FROM pages WHERE (${match}) ORDER BY CASE WHEN instr(canonicalName, ?) > 0 THEN 0 ELSE 1 END, (${count}) DESC, (${score}) DESC, idx DESC LIMIT 10`, args: [...triple, phraseOf(q), ...triple, ...triple] }
}

// proposed: one pass over the matching pages. df comes from them (a page that contains a word matches); N and the mean
// body length from the table (in the adapter: over the pages the run can read, with the same scope filter).
// MATERIALIZED keeps SQLite from evaluating the occurrence counts again in ORDER BY.
function proposed(q) {
  const ws = queryWords(q), args = [] // never empty for a non-blank query (queryWords falls back to today's words)
  const P = (v) => { args.push(v); return '?' } // SQLite binds ? left to right, so the text is built in that order
  const all = `ln || char(1) || ld || char(1) || lb`
  const cols = ws.map((w, k) => `CASE WHEN instr(ln, ${P(w)}) > 0 THEN 3 WHEN instr(ld, ${P(w)}) > 0 THEN 2 WHEN instr(lb, ${P(w)}) > 0 THEN 1 ELSE 0 END f${k}, ` +
    `CASE WHEN instr(${all}, ${P(w)}) > 0 THEN ` + ['ln', 'ld', 'lb'].map((c) => `(length(${c}) - length(replace(${c}, ${P(w)}, '')))`).join(' + ') + ` ELSE 0 END / ${w.length}.0 tf${k}`).join(', ')
  const where = ws.map((w) => `instr(${all}, ${P(w)}) > 0`).join(' OR ')
  const df = ws.map((_, k) => `sum(f${k} > 0) df${k}`).join(', ')
  const idf = (k) => `ln(1 + (s.n - s.df${k} + 0.5) / (s.df${k} + 0.5))`
  const norm = (k) => `CASE WHEN f${k} = 1 THEN ${1 - B} + ${B} * bl / s.avgl ELSE 1 END`
  const term = ws.map((_, k) => `CASE WHEN f${k} > 0 THEN ${idf(k)} * f${k} * tf${k} * ${K1 + 1} / (tf${k} + ${K1} * (${norm(k)})) ELSE 0 END`).join(' + ')
  const cov = ws.map((_, k) => `CASE WHEN f${k} > 0 THEN ${idf(k)} ELSE 0 END`).join(' + ')
  const tot = ws.map((_, k) => idf(k)).join(' + ')
  const phrase = P(phraseOf(q))
  const sql = `WITH m AS MATERIALIZED (SELECT id, idx, canonicalName, bl, ${cols} FROM pages WHERE ${where}),
    s AS (SELECT (SELECT count(*) FROM pages) n, (SELECT avg(bl) FROM pages) avgl, ${df} FROM m)
    SELECT id FROM m, s ORDER BY CASE WHEN instr(canonicalName, ${phrase}) > 0 THEN 0 ELSE 1 END, (${term}) * (${cov}) / (${tot}) DESC, idx DESC LIMIT 10`
  return { sql, args }
}

const db = createClient({ url: `file:${join(mkdtempSync(join(tmpdir(), 'knowledge-sql-')), 'pages.db')}` })
await db.execute('CREATE TABLE pages (id TEXT PRIMARY KEY, idx INTEGER, canonicalName TEXT, name TEXT, description TEXT, body TEXT, ln TEXT, ld TEXT, lb TEXT, bl INTEGER)')
await db.batch(pages.map((p, i) => ({ sql: 'INSERT INTO pages (id, idx, canonicalName, name, description, body, ln, ld, lb) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', args: [p.slug, i, canonicalKnowledgeName(p.name), p.name, p.description ?? '', p.body, p.name.toLowerCase(), (p.description ?? '').toLowerCase(), p.body.toLowerCase()] })), 'write')
await db.execute('UPDATE pages SET bl = length(lb)')

// the same order in JS, for the check
const corpus = pages.map((p, i) => ({ ...p, i, canon: canonicalKnowledgeName(p.name) }))
const inJs = (q) => { const score = proposedScorer(q, corpus), phrase = phraseOf(q); return corpus.map((p) => ({ p, s: score(p), t: p.canon.includes(phrase) ? 0 : 1 })).filter((x) => x.s > 0).sort((a, b) => a.t - b.t || b.s - a.s || b.p.i - a.p.i).slice(0, 10).map((x) => x.p.slug) }

const variants = { 'shipped (lower() at query time)': (q) => shipped(q, false), 'shipped, stored lowercase': (q) => shipped(q, true), 'proposed, stored lowercase': proposed }
const times = Object.fromEntries(Object.keys(variants).map((k) => [k, []]))
let same = 0, n = 0
for (const q of queries) {
  if (!queryWords(q).length) continue
  for (const [label, build] of Object.entries(variants)) {
    const { sql, args } = build(q)
    const t0 = performance.now()
    const ids = (await db.execute({ sql, args })).rows.map((r) => String(r.id))
    times[label].push(performance.now() - t0)
    if (label.startsWith('proposed')) { n++; same += JSON.stringify(ids) === JSON.stringify(inJs(q)) }
  }
}
const stat = (xs) => { const s = [...xs].sort((a, b) => a - b); return `median ${s[s.length >> 1].toFixed(1).padStart(6)} ms   p90 ${s[Math.floor(s.length * 0.9)].toFixed(1).padStart(6)} ms` }
console.log(`${pages.length} pages, ${(pages.reduce((s, p) => s + p.body.length, 0) / 1e6).toFixed(1)} M chars, ${n} queries; proposed SQL = proposed-order.mjs on ${same}/${n}`)
for (const [label, xs] of Object.entries(times)) console.log(`  ${label.padEnd(34)} ${stat(xs)}`)
