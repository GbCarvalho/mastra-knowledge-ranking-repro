// The Knowledge tests outside contract-search.mjs whose outcome could depend on the order of keyword search results
// (Mastra main at 39a7550d). Same harness: the matching set always comes from the store (so matching is exactly today's);
// only the order of the pages changes (phrase tier, then proposedScorer, then updatedAt DESC, then id ASC). Needs only @mastra/core:
//   node contract-search-more.mjs     (reads the template's dataset from GitHub at that commit)
//
// Ported here:
//  1. templates/template-knowledge-support-agent/tests/integration/demo.test.ts, retrievalBaseline: for each of 4+1 queries the
//     expected page must be in the top five of GET /knowledge/support/search (the only upstream assertion that pins a rank
//     of a real keyword search over a seeded corpus). The corpus is the template's own dataset (retail-pos-docs, software-integration),
//     seeded through Knowledge.upsertPage with the page name, description and body that seed-manifest.ts prepareDataset renders
//     (marker comment, https source marker, markdown, generated record fence, Source line, [[link]] list). Port fidelity: see report.
//  2. packages/core/src/knowledge/__tests__/page-read-parts.test.ts "says when search hit its limit": 3 equal pages, limit 2 and 5.
//  3. stores/_test-utils/src/domains/knowledge/search-snippets.ts "keeps total snippet cost bounded": the 50 big pages, limit 50;
//     checks the 50 hits and times the proposed scorer against the test's own 10 s ceiling.
import { canonicalKnowledgeName, Knowledge, knowledgeMemoryScopes } from '@mastra/core/knowledge'
import { InMemoryStore } from '@mastra/core/storage'
import { proposedScorer } from './proposed-order.mjs'

const host = { author: 'host' }
const pause = () => new Promise((r) => setTimeout(r, 15))

// ---------- the same re-ranker as contract-search.mjs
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
function ranker(store, scorer) {
  if (!scorer) return (input) => store.searchPages(input)
  return async (input) => {
    const all = await store.searchPages({ ...input, limit: 100 })
    const phrase = input.query.trim().toLowerCase().replace(/\s+/g, ' ')
    const score = scorer(input.query, await readablePages(store, input))
    const pages = all.filter((h) => h.type === 'page').map((h) => ({ h, phrase: canonicalKnowledgeName(h.page.name).includes(phrase) ? 0 : 1, s: score(h.page) }))
      .sort((a, b) => a.phrase - b.phrase || b.s - a.s || new Date(b.h.page.updatedAt) - new Date(a.h.page.updatedAt) || (a.h.page.id < b.h.page.id ? -1 : 1)).map((x) => x.h)
    return [...pages, ...all.filter((h) => h.type === 'note')].slice(0, input.limit ?? 20)
  }
}
const VARIANTS = { 'as shipped': null, 'proposed order': proposedScorer }

let fails = 0
const report = (ok, label, detail = '') => { if (!ok) fails++; console.log(`  ${ok ? 'pass' : 'FAIL'}  ${label}${detail ? `  ${detail}` : ''}`) }

// ---------- 1. the template's dataset, as prepareDataset renders it
const D = 'https://raw.githubusercontent.com/mastra-ai/mastra/39a7550d6ce0e2860ab19b1b646738fde5bb1766/templates/template-knowledge-support-agent/knowledge-datasets/'
const get = async (file) => { const r = await fetch(D + file); if (!r.ok) throw new Error(`${r.status} ${D}${file}`); return r.text() }
const md = async (file) => (await get(file)).replace(/\r\n/g, '\n').replace(/^(?:[ \t]*\n)+/u, '').trimEnd()
const manifest = async (file) => JSON.parse(await get(file))

// the template's own scope declarations (src/mastra/knowledge/index.ts)
function createKnowledge() {
  const memoryScopes = knowledgeMemoryScopes({ org: 'tenant:$tenantId' })
  const viewer = [{ principal: 'self', role: 'viewer' }]
  return new Knowledge({
    id: 'support',
    storage: new InMemoryStore(),
    scopes: {
      'resource:$resourceId': { ...memoryScopes['resource:$resourceId'], access: [...viewer] },
      'thread:$threadId': { ...memoryScopes['thread:$threadId'], access: [...viewer] },
      'tenant:$tenantId': { access: [...viewer] },
      'docs:$tenantId': { belongsTo: 'tenant:$tenantId', access: [{ principal: 'tenant:$tenantId', role: 'viewer' }] },
      'customer:$tenantId:$customerId': { belongsTo: 'tenant:$tenantId', access: [...viewer] },
    },
    tools: { read: true, write: false },
  })
}
const PROFILES = {
  'retailops-store-42': { tenantId: 'retailops', customerId: 'store-42' },
  'fieldretail-store-42': { tenantId: 'fieldretail', customerId: 'store-42' },
  'integration-team': { tenantId: 'software', customerId: 'example-app' },
}
const scopeAddress = (kind, p) => (kind === 'customer' ? `customer:${p.tenantId}:${p.customerId}` : `${kind}:${p.tenantId}`)

// seed-manifest.ts prepareDataset: body = marker line, https source marker line (when the source url is https), then
// [markdown, ...generated].join('\n\n') and a final newline; generated = record fence, Source line, "- [[ref]]" list
async function seed(knowledge, manifestFile, datasetId) {
  const m = await manifest(manifestFile)
  const dir = manifestFile.split('/')[0] // 'retail-pos' | 'software-integration'
  const byKey = new Map(m.pages.map((p) => [p.key, p]))
  const refOf = (p) => `${scopeAddress(p.scope.kind, PROFILES[p.scope.profile])}#${p.path}`
  const ordered = [...m.pages].sort((a, b) => a.path.split('/').length - b.path.split('/').length)
  for (const p of ordered) {
    const generated = []
    if (p.record) generated.push(`\`\`\`support-record\n${JSON.stringify({ topicTags: p.record.topicTags, observedOn: p.record.observedOn, state: p.record.state, summary: p.record.summary, applicability: p.record.applicability }, null, 2)}\n\`\`\``)
    let https = false
    if (p.source) {
      https = !!p.source.url && /^https:\/\//i.test(p.source.url)
      generated.push(`Source: ${p.source.kind}${p.source.url ? ` (${p.source.url})` : ''}${p.source.verifiedOn ? `; verified ${p.source.verifiedOn}` : ''}${p.source.license ? `; license: ${p.source.license}` : ''}.`)
    }
    if (p.links) generated.push(p.links.map((k) => `- [[${refOf(byKey.get(k))}]]`).join('\n'))
    const prefix = `<!-- knowledge-seed:page:${datasetId}:${p.key} -->\n${https ? '<!-- knowledge-seed:source:https -->\n' : ''}`
    const body = [prefix, [await md(`${dir}/${p.file}`), ...generated].filter(Boolean).join('\n\n'), '\n'].join('')
    await knowledge.upsertPage({ scope: scopeAddress(p.scope.kind, PROFILES[p.scope.profile]), path: p.path, name: p.title, description: p.description ?? '', body, author: `seed:${datasetId}` })
  }
}

const QUERIES = [
  // [query, expected ref, tenant principals of the owner, dataset]
  ['Wi-Fi intended network adjacent device', 'docs:retailops#guides/network', 'retail'],
  ['payment entry diagnostic report', 'docs:retailops#guides/payments', 'retail'],
  ['printer USB Bluetooth Ethernet', 'docs:retailops#guides/printer', 'retail'],
  ['pending payments factory reset', 'tenant:retailops#policies/safe-changes', 'retail'],
  ['401 WWW-Authenticate challenge', 'docs:software#guides/request-check', 'software'],
]
const FIXTURES = {
  retail: { held: ['tenant:retailops', 'customer:retailops:store-42'], seedWith: (k) => seed(k, 'retail-pos/docs-manifest.json', 'retail-pos-docs') },
  software: { held: ['tenant:software', 'customer:software:example-app'], seedWith: (k) => seed(k, 'software-integration/manifest.json', 'software-integration') },
}
const refOfPage = async (store, page) => {
  // build "scope#path" from the page ancestry the store knows
  const names = []
  let cur = page
  while (cur && !cur.isScope) { names.unshift(cur.key ?? cur.name); cur = cur.parentId ? await store.getPage({ id: cur.parentId, read: 'all' }) : null }
  return `${cur?.address}#${names.join('/')}`
}

console.log('1. template-knowledge-support-agent demo.test.ts retrievalBaseline (expected page in the top five)')
for (const [vname, v] of Object.entries(VARIANTS)) {
  console.log(` ${vname}`)
  const fixtures = {}
  for (const [name, f] of Object.entries(FIXTURES)) {
    const knowledge = createKnowledge()
    await f.seedWith(knowledge)
    const store = await knowledge.getStorage()
    const read = await knowledge.readScopeFor(f.held)
    fixtures[name] = { store, read, search: ranker(store, v) }
    if (vname === 'as shipped') {
      const readable = (await readablePages(store, { read })).map((p) => p.name)
      console.log(`   corpus "${name}": ${readable.length} readable pages: ${readable.join(' | ')}`)
    }
  }
  for (const [query, expected, fx] of QUERIES) {
    const { store, read, search } = fixtures[fx]
    const hits = await search({ query, read, limit: 20 })
    const refs = []
    for (const h of hits) refs.push(h.type === 'page' ? await refOfPage(store, h.page) : `note:${h.note.id}`)
    const rank = refs.indexOf(expected) + 1
    report(rank >= 1 && rank <= 5, `"${query}" -> ${expected} at rank ${rank}`, `[${refs.map((r) => r.replace(/^[a-z]+:[a-z]+#/, '#')).join(', ')}]`)
  }
}

// ---------- 2. page-read-parts.test.ts "says when search hit its limit"
console.log('\n2. page-read-parts.test.ts:595 search hit its limit (3 pages "Widget i"; limit 2 -> 2 hits, limit 5 -> 3 hits, i.e. fewer than the limit)')
for (const [vname, v] of Object.entries(VARIANTS)) {
  const store = await new InMemoryStore().getStore('knowledge')
  await store.init(); await store.dangerouslyClearAll()
  const scope = (await store.materializeScope({ address: 'docs:acme', declaration: 'docs:$t', name: 'docs:acme', provenance: host })).scope
  for (let i = 0; i < 3; i++) { await store.createPage({ parentId: scope.id, name: `Widget ${i}`, provenance: host }); await pause() }
  const read = { addresses: ['docs:acme'], prefixes: [], children: [] }
  const search = ranker(store, v)
  const two = (await search({ query: 'widget', read, limit: 2 })).map((h) => h.page.name)
  const five = (await search({ query: 'widget', read, limit: 5 })).length
  report(two.length === 2 && five === 3, `${vname}: limit 2 -> ${JSON.stringify(two)}, limit 5 -> ${five} hits (test asserts only the count)`)
}

// ---------- 3. search-snippets.ts "keeps total snippet cost bounded at the result limit on large bodies"
console.log('\n3. search-snippets.ts bounded cost: 50 pages of ~480 KB, query "needle", limit 50 (test: 50 hits, each has its needle, < 10 s)')
for (const [vname, v] of Object.entries(VARIANTS)) {
  const store = await new InMemoryStore().getStore('knowledge')
  await store.init(); await store.dangerouslyClearAll()
  const scope = (await store.materializeScope({ address: 'resource:u-1', declaration: 'resource:$r', name: 'r', provenance: host })).scope
  const big = `${'İ'.repeat(5_000)} ${'filler text '.repeat(40_000)}`
  for (let i = 0; i < 50; i++) await store.createPage({ parentId: scope.id, name: `Large ${i}`, body: `${big} needle-${i} at the end`, provenance: host })
  const read = { addresses: ['resource:u-1'], prefixes: [], children: [] }
  const t0 = performance.now()
  const hits = await ranker(store, v)({ query: 'needle', read, limit: 50 })
  const ms = performance.now() - t0
  report(hits.length === 50 && hits.every((h) => /needle-\d+ at the end/.test(h.page.body)) && ms < 10_000, `${vname}: ${hits.length} hits in ${ms.toFixed(0)} ms (includes listing every page body for the corpus in the proposed run)`)
}

console.log(fails ? `\n${fails} assertion(s) fail` : '\nall assertions pass')
