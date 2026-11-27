// The proposed order for Knowledge keyword search. A page matches when any query word is a substring of its name,
// description or body (today's rule, applied to the query words below). Each matched word scores
//   idf × field weight × saturated occurrences
// - idf: BM25's log(1 + (N − df + 0.5) / (df + 0.5)), df counted by the same substring rule over the pages the run can read
// - field weight: today's points (name 3, description 2, body 1)
// - occurrences: tf in name + description + body, saturated as in BM25 (k1 1.5); when the word is only in the body, also
//   normalized by body length (b 0.75)
// The page's sum is multiplied by the share of the query's total idf that the page covers. The phrase-in-name tier stays
// first; ties keep today's order (updatedAt, then id).
export const K1 = 1.5
export const B = 0.75

// Today's split (lowercase, whitespace, distinct, first 16), with punctuation trimmed: opening brackets and quotes off the
// start, closing ones and sentence punctuation off the end. "configure?" → "configure", "(createTool)," → "createtool";
// ".env", "50%" and "a_b" stay as they are. If no word is left (a query of only "?"), today's words are used.
const LEAD = /^[([{'"]+/
const TRAIL = /[)\]}'"?!.,;:]+$/
export const queryWords = (query, { trim = true } = {}) => {
  const today = [...new Set(query.toLowerCase().split(/\s+/).filter(Boolean))]
  const trimmed = [...new Set(today.map((w) => w.replace(LEAD, '').replace(TRAIL, '')).filter(Boolean))]
  return (trim && trimmed.length ? trimmed : today).slice(0, 16)
}

const lowered = new WeakMap()
const low = (p) => {
  if (!lowered.has(p)) lowered.set(p, [(p.name ?? '').toLowerCase(), (p.description ?? '').toLowerCase(), (p.body ?? '').toLowerCase()])
  return lowered.get(p)
}
const count = (s, w) => s.split(w).length - 1

// corpus: the pages the run can read. Returns page => score; 0 means the page contains no query word.
// The options exist only to measure each part on its own (the bench's ablation rows); the defaults are the proposal.
export function proposedScorer(query, corpus, { occurrences = true, coverage = true, normEveryField = false, trim = true } = {}) {
  const words = queryWords(query, { trim })
  const N = corpus.length
  const avg = corpus.reduce((s, p) => s + low(p)[2].length, 0) / N || 1
  const idf = words.map((w) => {
    const df = corpus.filter((p) => low(p).some((field) => field.includes(w))).length
    return Math.log(1 + (N - df + 0.5) / (df + 0.5))
  })
  const total = idf.reduce((a, b) => a + b, 0)
  return (page) => {
    const [n, d, b] = low(page)
    let score = 0, covered = 0
    words.forEach((w, k) => {
      const f = n.includes(w) ? 3 : d.includes(w) ? 2 : b.includes(w) ? 1 : 0
      if (!f) return
      covered += idf[k]
      if (!occurrences) { score += idf[k] * f; return }
      const tf = count(n, w) + count(d, w) + count(b, w)
      // length normalization only for a body-only hit: name and description are short fields, and normalizing them by the
      // body would boost pages whose body is empty
      const norm = f === 1 || normEveryField ? 1 - B + (B * b.length) / avg : 1
      score += (idf[k] * f * tf * (K1 + 1)) / (tf + K1 * norm)
    })
    return covered && coverage ? (score * covered) / total : covered ? score : 0
  }
}
