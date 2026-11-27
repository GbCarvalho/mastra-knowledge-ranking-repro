// Mastra's own Knowledge search contract tests (stores/_test-utils/src/domains/knowledge/pages.ts, "search and activity" and
// the search part of "read scope filtering", main at 39a7550d), ported to plain JS with their expectations unchanged, and run
// against the in-memory store as shipped and against re-rankings of its results. The matching set always comes from the
// store (so matching is exactly today's); only the order of the pages changes. Needs only @mastra/core:
//   node contract-search.mjs
import { canonicalKnowledgeName } from '@mastra/core/knowledge'
import { InMemoryStore } from '@mastra/core/storage'
import { isDeepStrictEqual } from 'node:util'
import { proposedScorer, queryWords } from './proposed-order.mjs'

const host = { author: 'host' }
const alex = { author: 'agent:alex', sourceThreadId: 't1' }
const ORG = 'org:$orgId'
const RESOURCE = 'resource:$resourceId'
const read = (addresses, prefixes = [], children = []) => ({ addresses, prefixes, children })
const pause = () => new Promise((r) => setTimeout(r, 15))

// ---------- rankers over the store's own matches
async function readablePages(store, input) {
  const out = []
  let cursor
  do {
    const r = await store.listPages({ read: input.read, cursor, limit: 100 })
    out.push(...r.pages.filter((p) => !p.isScope && (!input.scopeIds || input.scopeIds.includes(p.scopeId))))
    cursor = r.nextCursor
  } while (cursor)
  return out
}
// null = the store as shipped; otherwise proposedScorer options (defaults = the proposal; the others are ablation rows)
const VARIANTS = {
  'as shipped': null,
  'rarity × field weight': { occurrences: false, coverage: false },
  '+ occurrences, length norm on every field': { coverage: false, normEveryField: true },
  '+ coverage, length norm on every field': { normEveryField: true },
  'proposed order': {},
  'proposed without the punctuation trim': { trim: false },
}
function ranker(store, opts) {
  if (!opts) return (input) => store.searchPages(input)
  return async (input) => {
    const words = queryWords(input.query, opts)
    if (!words.length) return []
    // matching: today's rule on the query words, done by the store itself (pages first, then notes)
    const all = await store.searchPages({ ...input, query: words.join(' '), limit: 50 })
    const phrase = input.query.trim().toLowerCase().replace(/\s+/g, ' ')
    const score = proposedScorer(input.query, await readablePages(store, input), opts)
    const pages = all.filter((h) => h.type === 'page').map((h) => ({ h, phrase: canonicalKnowledgeName(h.page.name).includes(phrase) ? 0 : 1, s: score(h.page) }))
      .sort((a, b) => a.phrase - b.phrase || b.s - a.s || new Date(b.h.page.updatedAt) - new Date(a.h.page.updatedAt) || (a.h.page.id < b.h.page.id ? -1 : 1)).map((x) => x.h)
    return [...pages, ...all.filter((h) => h.type === 'note')].slice(0, input.limit ?? 20)
  }
}

// ---------- the contract tests, as written upstream (expectations unchanged)
const TESTS = {
  'searches readable pages and visible notes only': async ({ store, search, scope, page, check }) => {
    const acme = await scope('org:acme', ORG)
    const user = await scope('resource:u1', RESOURCE)
    const p = await page(acme.id, 'Billing', { body: 'invoices go out monthly' })
    const q = await page(acme.id, 'Support')
    const note = await store.addNote({ pageId: q.id, text: 'Invoices are emailed', stampScopeIds: [acme.id], mentions: [], provenance: alex })
    await store.addNote({ pageId: q.id, text: 'invoice dispute for u1', stampScopeIds: [user.id], mentions: [], provenance: alex })
    const hits = await search({ query: 'INVOICE', read: read(['org:acme']) })
    check('INVOICE', hits.map((hit) => (hit.type === 'page' ? `page:${hit.page.id}` : `note:${hit.note.id}`)), [`page:${p.id}`, `note:${note.id}`])
    check('invoice in u1 scope', await search({ query: 'invoice', read: read(['org:acme']), scopeIds: [user.id] }), [])
  },
  'matches any query word, ranking phrase-in-name, then words matched, then weight name > description > body, then notes': async ({ store, search, scope, page, check }) => {
    const acme = await scope('org:acme', ORG)
    await scope('org:refund', ORG)
    const phrase = await page(acme.id, 'Refund approval rules'); await pause()
    const scattered = await page(acme.id, 'Approval of a refund'); await pause()
    const acrossFields = await page(acme.id, 'Refunds', { description: 'Who gives APPROVAL' }); await pause()
    const inBody = await page(acme.id, 'Billing', { body: 'Each refund requires approval from finance.' }); await pause()
    const nameOnly = await page(acme.id, 'Refund window'); await pause()
    await page(acme.id, 'Unrelated', { body: 'Window cleaning schedule.' })
    const noteBoth = await store.addNote({ pageId: nameOnly.id, text: 'Every refund needs approval.', stampScopeIds: [acme.id], mentions: [], provenance: alex })
    await store.addNote({ pageId: nameOnly.id, text: 'Approval is logged.', stampScopeIds: [acme.id], mentions: [], provenance: alex })
    const r = read(['org:acme', 'org:refund'])
    const label = (hit) => (hit.type === 'page' ? `page:${hit.page.name}` : `note:${hit.note.text}`)
    check('"refund approval": phrase, words, points, notes', (await search({ query: '  refund   APPROVAL ', read: r })).map(label),
      [`page:${phrase.name}`, `page:${scattered.name}`, `page:${acrossFields.name}`, `page:${inBody.name}`, `page:${nameOnly.name}`, `note:${noteBoth.text}`, 'note:Approval is logged.'])
    check('"refund approval", limit 2', (await search({ query: 'refund approval', read: r, limit: 2 })).map(label), [`page:${phrase.name}`, `page:${scattered.name}`])
    check('"REFUND": one word, newest first per tier', (await search({ query: 'REFUND', read: r })).map(label),
      [`page:${nameOnly.name}`, `page:${acrossFields.name}`, `page:${scattered.name}`, `page:${phrase.name}`, `page:${inBody.name}`, `note:${noteBoth.text}`])
    check('blank query', await search({ query: '   ', read: r }), [])
    check('repeated words count once (length 7)', (await search({ query: 'refund approval refund', read: r })).map(label).length, 7)
    check('"approval RULES" first', (await search({ query: 'approval  RULES', read: r })).map(label).slice(0, 1), [`page:${phrase.name}`])
  },
  'ranks by words matched, then field weight, then recency, and never returns pages that match no word': async ({ search, scope, page, check }) => {
    const acme = await scope('org:acme', ORG)
    const inName = await page(acme.id, 'Zebra care'); await pause()
    const inDescription = await page(acme.id, 'Stripes', { description: 'About a zebra' }); await pause()
    const bothInBody = await page(acme.id, 'Safari', { body: 'A zebra and a giraffe walk by.' }); await pause()
    const oneInBody = await page(acme.id, 'Savanna', { body: 'A giraffe grazes.' }); await pause()
    await page(acme.id, 'Penguins', { body: 'Cold weather birds.' })
    const label = (hit) => (hit.type === 'page' ? hit.page.name : hit.note.text)
    const r = read(['org:acme'])
    check('body-only hit carries the body', (await search({ query: 'grazes', read: r })).find((hit) => hit.type === 'page')?.page.body, 'A giraffe grazes.')
    check('"zebra giraffe lion": 2 body words beat 1 name word', (await search({ query: 'zebra giraffe lion', read: r })).map(label), [bothInBody.name, inName.name, inDescription.name, oneInBody.name])
    check('"zebra": name > description > body', (await search({ query: 'zebra', read: r })).map(label), [inName.name, inDescription.name, bothInBody.name])
    check('"giraffe", limit 1: newest on equal points', (await search({ query: 'giraffe', read: r, limit: 1 })).map(label), [oneInBody.name])
  },
  'ranks the page that has every query word above newer pages that match one word in their name': async ({ search, scope, page, check }) => {
    const acme = await scope('org:acme', ORG)
    const podcast = await page(acme.id, 'Opus 5.5 launches: is Anthropic back?', { body: 'Peter Steinberger, creator of OpenClaw, joins the show.' }); await pause()
    const peter = await page(acme.id, 'Peter profile', { body: 'Bio.' }); await pause()
    const steinberger = await page(acme.id, 'Steinberger interview', { body: 'Notes.' }); await pause()
    const openclaw = await page(acme.id, 'OpenClaw roadmap', { body: 'Plans.' })
    const names = async (query) => (await search({ query, read: read(['org:acme']) })).map((hit) => (hit.type === 'page' ? hit.page.name : hit.note.text))
    check('"Peter Steinberger OpenClaw"', await names('Peter Steinberger OpenClaw'), [podcast.name, openclaw.name, steinberger.name, peter.name])
  },
  'uses only the first 16 distinct words of a long query': async ({ search, scope, page, check }) => {
    const acme = await scope('org:acme', ORG)
    const early = await page(acme.id, 'Alpha guide', { body: 'Body.' })
    await page(acme.id, 'Zulu guide', { body: 'Body.' })
    const filler = Array.from({ length: 15 }, (_, i) => `filler${i}`).join(' ')
    const hits = await search({ query: `alpha ${filler} zulu`, read: read(['org:acme']) })
    check('17th word ignored', hits.map((hit) => (hit.type === 'page' ? hit.page.name : hit.note.text)), [early.name])
  },
  'never counts a hidden note toward search results or the limit': async ({ store, search, scope, page, check }) => {
    const acme = await scope('org:acme', ORG)
    const user = await scope('resource:u1', RESOURCE)
    const p = await page(acme.id, 'Launch')
    const visible = await store.addNote({ pageId: p.id, text: 'launch checklist approved', stampScopeIds: [acme.id], mentions: [], provenance: alex }); await pause()
    await store.addNote({ pageId: p.id, text: 'launch checklist private draft', stampScopeIds: [user.id], mentions: [], provenance: alex })
    const hits = await search({ query: 'checklist private', read: read(['org:acme']), limit: 1 })
    check('hidden note not counted', hits.map((hit) => (hit.type === 'note' ? hit.note.id : hit.page.id)), [visible.id])
  },
  'treats % and _ in the query as literal characters': async ({ search, scope, page, check }) => {
    const acme = await scope('org:acme', ORG)
    const percent = await page(acme.id, 'Discount 50% off')
    const underscore = await page(acme.id, 'Flag a_b')
    await page(acme.id, 'Discount 500 off')
    await page(acme.id, 'Flag axb')
    const r = read(['org:acme'])
    const ids = async (query) => (await search({ query, read: r })).map((hit) => (hit.type === 'page' ? hit.page.id : hit.note.id))
    check('"50%"', await ids('50%'), [percent.id])
    check('"a_b"', await ids('a_b'), [underscore.id])
    check('"off 50%" first', (await ids('off 50%'))[0], percent.id)
    check('"off 50%" length 2', (await ids('off 50%')).length, 2)
  },
  'treats a page in an unreadable scope exactly like a missing one (search part)': async ({ search, scope, page, check }) => {
    const acme = await scope('org:acme', ORG)
    const globex = await scope('org:globex', ORG)
    const visible = await page(acme.id, 'Refund policy', { key: 'refunds' })
    await page(globex.id, 'Refund policy', { key: 'refunds' })
    check('"refund" in acme', (await search({ query: 'refund', read: read(['org:acme']) })).map((hit) => hit.page.id), [visible.id])
  },
}

// ---------- run every test under every variant
for (const [vname, v] of Object.entries(VARIANTS)) {
  let pass = 0, fail = 0
  const lines = []
  for (const [tname, body] of Object.entries(TESTS)) {
    const store = await new InMemoryStore().getStore('knowledge')
    await store.init(); await store.dangerouslyClearAll()
    const scope = async (address, declaration, parentId) => (await store.materializeScope({ address, declaration, name: address, parentId, provenance: host })).scope
    const page = (parentId, name, extra = {}) => store.createPage({ parentId, name, provenance: alex, ...extra })
    const check = (label, actual, expected) => {
      const ok = isDeepStrictEqual(actual, expected)
      ok ? pass++ : fail++
      if (!ok) lines.push(`    ✗ ${tname}\n        ${label}\n        expected ${JSON.stringify(expected)}\n        got      ${JSON.stringify(actual)}`)
    }
    await body({ store, search: ranker(store, v), scope, page, check })
  }
  console.log(`\n${vname}: ${pass} assertions pass, ${fail} fail`)
  if (lines.length) console.log(lines.join('\n'))
}

// ---------- not an upstream test: what the punctuation trim changes (matching included), today vs proposed
{
  const store = await new InMemoryStore().getStore('knowledge')
  await store.init(); await store.dangerouslyClearAll()
  const acme = (await store.materializeScope({ address: 'org:acme', declaration: ORG, name: 'org:acme', provenance: host })).scope
  for (const [name, body] of [['Configure memory', 'Set lastMessages.'], ['Environment variables', 'Set them in your shell.'], ['Load .env files', 'Mastra reads .env at startup.'], ['FAQ', 'Why? Because.']]) {
    await store.createPage({ parentId: acme.id, name, body, provenance: alex }); await pause()
  }
  console.log('\npunctuation trim (pages: Configure memory, Environment variables, Load .env files, FAQ)')
  for (const query of ['configure?', 'how do I configure memory?', '.env', '?']) {
    const row = []
    for (const v of ['as shipped', 'proposed order']) row.push(`${v}: ${JSON.stringify((await ranker(store, VARIANTS[v])({ query, read: read(['org:acme']) })).map((h) => h.page.name))}`)
    console.log(`  ${JSON.stringify(query).padEnd(30)} ${row.join('   ')}`)
  }
}
