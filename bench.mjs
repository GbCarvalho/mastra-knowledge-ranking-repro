// Knowledge keyword search: today's order, the proposed order and BM25 on Mastra's own docs, loaded as
// docs/knowledge/load-your-content shows (one page per doc, name = title, body = markdown). Needs @mastra/core and
// @mastra/libsql; the pages are the docs of the @mastra/* packages in package.json:
//   node bench.mjs queries.json [--json out.json]
// queries.json: [{ id, query, style, page?: "<doc slug>" (synthetic: the page it was written from), grades?: { "<slug>": 0|1|2 },
//   secondRound?: ["<slug>"] (the pages among grades that the second blind round graded) }]
// Synthetic queries are scored against their page (hit@3, MRR@10); graded queries by "a page graded 2 in the top 5" and nDCG@5.
// After the tables it prints the other numbers the README and the issue quote: the gain with first-round grades only, the
// one-word queries, and the Valkey example word by word.
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createClient } from '@libsql/client'
import { canonicalKnowledgeName, Knowledge } from '@mastra/core/knowledge'
import { LocalFilesystem, Workspace } from '@mastra/core/workspace'
import { LibSQLStore } from '@mastra/libsql'
import { pages } from './load-docs.mjs'
import { proposedScorer, queryWords } from './proposed-order.mjs'

const args = process.argv.slice(2)
const jsonOut = args.includes('--json') ? args[args.indexOf('--json') + 1] : null
// near-duplicate issues (the same question asked again) are left out, so they do not count twice
const queries = JSON.parse(readFileSync(args[0], 'utf8')).filter((q) => !q.duplicateOf)
const work = mkdtempSync(join(tmpdir(), 'knowledge-bench-'))
const TIE_ORDERS = 200
console.log(`${pages.length} doc pages, ${queries.length} queries`)

const clean = (q) => q.replace(/["`“”]/g, ' ').trim() // what knowledge_search does with quote marks
const phraseOf = (q) => q.toLowerCase().replace(/\s+/g, ' ')
const corpus = pages.map((p, i) => ({ ...p, i, canon: canonicalKnowledgeName(p.name), low: [p.name.toLowerCase(), '', p.body.toLowerCase()] }))
const rng = (seed) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32 }

// today's order in JS: phrase tier, words matched, points, then the tie order (later write first, or random)
function todayKeys(q, words = queryWords(q, { trim: false })) {
  const phrase = phraseOf(q)
  return corpus.map((p) => {
    let m = 0, s = 0
    for (const w of words) { const f = p.low[0].includes(w) ? 3 : p.low[1].includes(w) ? 2 : p.low[2].includes(w) ? 1 : 0; if (f) { m++; s += f } }
    return { p, m, s, t: p.canon.includes(phrase) ? 0 : 1 }
  }).filter((x) => x.m).sort((a, b) => a.t - b.t || b.m - a.m || b.s - a.s)
}
const proposed = (opts, keep) => async (q0) => { // keep: a filter on the query words (the stopwords row); the phrase tier still uses the whole query
  const q = clean(q0), phrase = phraseOf(q), ws = keep ? queryWords(q).filter(keep) : [], score = proposedScorer(ws.length ? ws.join(' ') : q, corpus, opts)
  return corpus.map((p) => ({ p, s: score(p), t: p.canon.includes(phrase) ? 0 : 1 })).filter((x) => x.s > 0)
    .sort((a, b) => a.t - b.t || b.s - a.s || b.p.i - a.p.i).slice(0, 10).map((x) => x.p.slug)
}

// ---- engines: each returns the top 10 slugs (the tie-order engine returns one top 10 per order)
const main = {}, ablation = {}, alternatives = {}
{ // Knowledge as it ships (LibSQLStore), through the store call knowledge_search makes
  const k = new Knowledge({ id: 'docs', storage: new LibSQLStore({ id: 'docs', url: `file:${join(work, 'k.db')}` }), scopes: { 'docs:$name': { description: 'Mastra docs', access: [{ principal: 'self', role: 'viewer' }] } }, tools: { read: true }, instructions: false })
  const slugOf = new Map()
  for (const p of pages) slugOf.set((await k.upsertPage({ scope: 'docs:mastra', path: p.slug, name: p.name, body: p.body, author: 'bench' })).page.id, p.slug)
  const store = await k.getStorage(), read = await k.readScopeFor(['docs:mastra'])
  main['today (LibSQLStore as shipped)'] = async (q) => (await store.searchPages({ query: clean(q), read, limit: 10 })).filter((h) => h.type === 'page').map((h) => slugOf.get(h.page.id))
}
// Pages written in the same millisecond tie on updatedAt and are then ordered by a random id, so today's numbers depend
// on write order. This row averages today's order over random tie orders.
main[`today, mean of ${TIE_ORDERS} tie orders`] = async (q) => {
  const keys = todayKeys(clean(q))
  const cut = keys[Math.min(9, keys.length - 1)], cand = cut ? keys.filter((x) => x.t < cut.t || (x.t === cut.t && (x.m > cut.m || (x.m === cut.m && x.s >= cut.s)))) : []
  return Array.from({ length: TIE_ORDERS }, (_, seed) => {
    const r = rng(seed + 1), tie = new Map(cand.map((x) => [x, r()]))
    return [...cand].sort((a, b) => a.t - b.t || b.m - a.m || b.s - a.s || tie.get(a) - tie.get(b)).slice(0, 10).map((x) => x.p.slug)
  })
}
main['proposed order'] = proposed()
const todayRanked = (q, words) => todayKeys(q, words).sort((a, b) => a.t - b.t || b.m - a.m || b.s - a.s || b.p.i - a.p.i)
const todayFixed = (q, words) => todayRanked(q, words).slice(0, 10).map((x) => x.p.slug)
ablation['today + punctuation trim'] = async (q) => todayFixed(clean(q), queryWords(clean(q)))
// simpler alternatives on today's order (with the trim): drop English function words, or drop words most pages contain;
// and the proposal with the same stopwords dropped
const STOP = new Set('a about an and are as at be been but by can could do does did for from has have how i if in into is it its may me might my no not of on or our should so than that the their them then there these they this to us was we were what when where which who why will with would you your'.split(' '))
alternatives['today, English stopwords removed'] = async (q0) => { const q = clean(q0), ws = queryWords(q).filter((w) => !STOP.has(w)); return todayFixed(q, ws.length ? ws : queryWords(q)) }
const dfShare = (w) => corpus.filter((p) => p.low.some((f) => f.includes(w))).length / corpus.length
alternatives['today, words in over half the pages dropped'] = async (q0) => { const q = clean(q0), ws = queryWords(q).filter((w) => dfShare(w) <= 0.5); return todayFixed(q, ws.length ? ws : queryWords(q)) }
alternatives['proposed, English stopwords removed'] = proposed(undefined, (w) => !STOP.has(w))
ablation['rarity × field weight'] = proposed({ occurrences: false, coverage: false })
ablation['+ occurrences, length norm on every field'] = proposed({ coverage: false, normEveryField: true })
ablation['+ coverage, length norm on every field'] = proposed({ normEveryField: true })
ablation['+ length norm only for body hits (proposed)'] = proposed()
ablation['proposed without the punctuation trim'] = proposed({ trim: false })
{ // Mastra's own BM25 (Workspace search)
  const ws = new Workspace({ filesystem: new LocalFilesystem({ basePath: work }), bm25: true })
  for (const p of pages) await ws.index(p.slug, `${p.name}\n${p.body}`)
  main['workspace BM25'] = async (q) => (await ws.search(q, { topK: 10 })).map((r) => r.id)
}
{ // SQLite FTS5 bm25() in the same LibSQL file type, accents folded; prefix terms keep "refund" matching "refunds"
  const db = createClient({ url: `file:${join(work, 'fts.db')}` })
  await db.execute(`CREATE VIRTUAL TABLE t USING fts5(slug UNINDEXED, name, body, tokenize='unicode61 remove_diacritics 2')`)
  await db.batch(pages.map((p) => ({ sql: 'INSERT INTO t VALUES (?, ?, ?)', args: [p.slug, p.name, p.body] })), 'write')
  for (const prefix of [false, true])
    main[`LibSQL FTS5 bm25${prefix ? ' (prefix terms)' : ''}`] = async (q) => {
      const toks = [...new Set(q.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 2))]
      if (!toks.length) return []
      const match = toks.map((w) => `"${w.replace(/"/g, '""')}"${prefix ? '*' : ''}`).join(' OR ')
      return (await db.execute({ sql: 'SELECT slug FROM t WHERE t MATCH ? ORDER BY bm25(t, 0, 3.0, 1.0) LIMIT 10', args: [match] })).rows.map((r) => String(r.slug))
    }
}

// ---- metrics per query: [primary, secondary, ungraded top-5 slots]; a tie-order engine averages over its orders
const dcg = (gs) => gs.reduce((s, g, i) => s + (2 ** g - 1) / Math.log2(i + 2), 0)
function metrics(q, top) {
  if (!q.grades) { const r = top.indexOf(q.page); return [r >= 0 ? 1 / (r + 1) : 0, r >= 0 && r < 3 ? 1 : 0, 0] }
  const gs = top.slice(0, 5).map((s) => q.grades[s] ?? 0), ideal = Object.values(q.grades).filter((g) => g > 0).sort((x, y) => y - x).slice(0, 5)
  return [ideal.length ? dcg(gs) / dcg(ideal) : 0, ideal[0] === 2 ? (gs.includes(2) ? 1 : 0) : null, top.slice(0, 5).filter((s) => !(s in q.grades)).length / 5]
}
const avg = (xs) => { const v = xs.filter((x) => x !== null); return v.reduce((a, b) => a + b, 0) / v.length }
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s[s.length >> 1] }
function boot(a, b, n = 4000) { // paired bootstrap of mean(b − a), 95% interval
  const d = a.map((x, i) => b[i] - x).filter((x) => !Number.isNaN(x)), r = rng(7), means = []
  for (let k = 0; k < n; k++) { let s = 0; for (let j = 0; j < d.length; j++) s += d[Math.floor(r() * d.length)]; means.push(s / d.length) }
  means.sort((x, y) => x - y)
  return [avg(d), means[Math.floor(0.025 * n)], means[Math.floor(0.975 * n)]]
}

const out = {}, bodyLen = new Map(pages.map((p) => [p.slug, p.body.length]))
for (const style of [...new Set(queries.map((q) => q.style))]) {
  const qs = queries.filter((q) => q.style === style), graded = qs.every((q) => q.grades)
  const head = graded ? 'answer in top 5   nDCG@5   ungraded top-5 slots' : 'top 3    MRR@10'
  const per = {}, top3 = {}, spread = { 0: [], 1: [] } // spread: today's metric under each tie order
  for (const [group, engines] of [['', main], ['ablation: each part of the proposal', ablation], ['simpler alternatives', alternatives]]) {
    console.log(`\n${style} (${qs.length} queries)${group ? `, ${group}` : ''}`.padEnd(88) + head)
    for (const [name, search] of Object.entries(engines)) {
      const rows = [], lens = []
      const orders = []
      for (const q of qs) {
        const res = await search(q.query), lists = Array.isArray(res[0]) ? res : [res]
        const ms = lists.map((t) => metrics(q, t))
        rows.push([0, 1, 2].map((j) => (ms[0][j] === null ? null : avg(ms.map((m) => m[j])))))
        lens.push(...lists[0].slice(0, 3).map((s) => bodyLen.get(s)))
        if (lists.length > 1) orders.push(ms)
      }
      per[name] = rows; top3[name] = lens
      if (orders.length) for (const j of [0, 1]) for (let k = 0; k < TIE_ORDERS; k++) spread[j].push(avg(orders.map((ms) => ms[k][j])))
      const [a, b, u] = [0, 1, 2].map((j) => avg(rows.map((r) => r[j])))
      console.log(`  ${name.padEnd(70)} ${graded ? `${(b * 100).toFixed(1).padStart(5)}% of ${rows.filter((r) => r[1] !== null).length}     ${a.toFixed(3)}    ${(u * 100).toFixed(1)}%` : `${(b * 100).toFixed(0).padStart(4)}%    ${a.toFixed(3)}`}`)
    }
  }
  const base = `today, mean of ${TIE_ORDERS} tie orders`, mine = 'proposed order'
  const sp = spread[graded ? 1 : 0]
  console.log(`  today across the ${TIE_ORDERS} tie orders: ${graded ? 'answer in top 5' : 'MRR@10'} from ${(Math.min(...sp) * (graded ? 100 : 1)).toFixed(graded ? 1 : 3)} to ${(Math.max(...sp) * (graded ? 100 : 1)).toFixed(graded ? 1 : 3)}`)
  for (const j of graded ? [1, 0] : [0]) {
    const pairs = per[base].map((r, i) => [r[j], per[mine][i][j]]).filter(([x, y]) => x !== null && y !== null)
    const [d, lo, hi] = boot(pairs.map((p) => p[0]), pairs.map((p) => p[1]))
    const better = pairs.filter(([x, y]) => y > x + 1e-9).length, worse = pairs.filter(([x, y]) => y < x - 1e-9).length
    const label = graded ? (j === 1 ? 'answer in top 5' : 'nDCG@5') : 'MRR@10'
    console.log(`  proposed − today (mean tie order), ${label}: ${d >= 0 ? '+' : ''}${d.toFixed(3)} [${lo.toFixed(3)}, ${hi.toFixed(3)}]; proposed better on ${better}, worse on ${worse}, same on ${pairs.length - better - worse}`)
  }
  if (graded) { // answer in top 5 for the proposal and today's mean, with the second round's grades dropped: the pages it graded count as ungraded (0)
    const firstRound = qs.map((q) => ({ ...q, grades: Object.fromEntries(Object.entries(q.grades).filter(([s]) => !q.secondRound?.includes(s))) }))
    const parts = []
    for (const name of [mine, base]) {
      const hits = []
      for (const q of firstRound) {
        const res = await main[name](q.query), lists = Array.isArray(res[0]) ? res : [res], ms = lists.map((t) => metrics(q, t)[1])
        if (ms[0] !== null) hits.push(avg(ms))
      }
      const n = hits.reduce((a, b) => a + b, 0)
      parts.push(`${name} ${+n.toFixed(1)} of ${hits.length} (${((n / hits.length) * 100).toFixed(1)}%)`)
    }
    console.log(`  first-round grades only, answer in top 5: ${parts.join(' · ')}`)
  }
  console.log(`  median body of the top 3 (corpus median ${median(pages.map((p) => p.body.length))} chars): ` + Object.keys(main).map((n) => `${n} ${median(top3[n])}`).join(' · '))
  // today's state: query words used and pages matched, per query
  const matched = qs.map((q) => [queryWords(clean(q.query), { trim: false }).length, todayKeys(clean(q.query)).length])
  const lens = pages.map((p) => p.body.length).sort((a, b) => a - b), at = (f) => lens[Math.floor(f * (lens.length - 1))]
  out[style] = { per, top3, spread, matched, corpus: { pages: pages.length, p25: at(0.25), median: at(0.5), p75: at(0.75) } }
}

// One-word queries: each distinct word of the keyword queries, searched alone. There are no relevance labels for them, so
// this only counts how often the order changes and how long the top pages are.
const oneWords = [...new Set(queries.filter((q) => q.style.includes('keyword')).flatMap((q) => queryWords(clean(q.query))))]
if (oneWords.length) {
  const hit = oneWords.filter((w) => todayKeys(w, [w]).length), lt = [], lp = []
  let diff = 0
  for (const w of hit) {
    const a = todayFixed(w, [w]), b = await main['proposed order'](w)
    if (a.slice(0, 5).join() !== b.slice(0, 5).join()) diff++
    lt.push(...a.slice(0, 3).map((s) => bodyLen.get(s))); lp.push(...b.slice(0, 3).map((s) => bodyLen.get(s)))
  }
  console.log(`\none-word queries: ${oneWords.length} distinct words in the keyword queries, ${hit.length} match some page; the top 5 differs from today's (pages written in slug order) for ${diff}; median body of the top 3: today ${median(lt)}, proposed ${median(lp)} chars`)
}

// The issue's Example Use Case, word by word: each term is the word's share of the proposed score (the score of that word
// searched alone); the page's score is the sum of its terms × coverage.
const EXAMPLE = 'Valkey support Redis compatible storage backend'
const ex = queries.find((q) => q.query === EXAMPLE)
if (ex) {
  const ws = queryWords(EXAMPLE), score = proposedScorer(EXAMPLE, corpus), bySlug = new Map(corpus.map((p) => [p.slug, p]))
  const row = (s) => `${s} (${bodyLen.get(s)} chars${s in ex.grades ? `, grade ${ex.grades[s]}` : ''})`
  const today = todayRanked(EXAMPLE), prop = await main['proposed order'](EXAMPLE), rankToday = (s) => today.findIndex((x) => x.p.slug === s) + 1
  console.log(`\nexample "${EXAMPLE}" (${ex.id}), pages that contain each word: ${ws.map((w) => `${w} ${corpus.filter((p) => p.low.some((f) => f.includes(w))).length}`).join(', ')}`)
  // today's rows down to the proposal's first page, so the tie it sits in shows
  console.log(`  today, pages written in slug order (a tie goes to the later one): ${today.slice(0, Math.max(5, rankToday(prop[0]))).map((x, i) => `${i + 1}. ${row(x.p.slug)}, ${x.m} words, ${x.s} points`).join(' · ')}`)
  console.log(`  proposed: ${prop.slice(0, 5).map((s, i) => `${i + 1}. ${row(s)}, score ${score(bySlug.get(s)).toFixed(2)}, today's rank ${rankToday(s)}`).join(' · ')}`)
  for (const s of new Set([...today.slice(0, 5).map((x) => x.p.slug), ...prop.slice(0, 5)])) {
    const p = bySlug.get(s), terms = ws.map((w) => {
      const t = proposedScorer(w, corpus)(p)
      const tf = p.low.reduce((n, f) => n + f.split(w).length - 1, 0)
      return t ? `${w}: ${p.low[0].includes(w) ? 'name' : 'body'} hit, ${tf} occurrence${tf === 1 ? '' : 's'}, ${t.toFixed(2)}` : null
    })
    console.log(`  ${s.padEnd(40)} score ${score(p).toFixed(2)}; terms: ${terms.filter(Boolean).join('; ')}`)
  }
}
if (jsonOut) writeFileSync(jsonOut, JSON.stringify(out))
