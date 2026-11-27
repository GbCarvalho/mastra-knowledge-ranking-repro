// Mastra's own docs as Knowledge pages, loaded as docs/knowledge/load-your-content shows: every doc installed with
// @mastra/* (dist/docs/references), one page per doc, name = title, body = markdown, deduplicated by file name
// (the largest copy wins), sorted by slug.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const docs = new Map()
for (const pkg of readdirSync('node_modules/@mastra')) {
  const dir = join('node_modules/@mastra', pkg, 'dist/docs/references')
  let files = []
  try { files = readdirSync(dir).filter((f) => f.endsWith('.md')) } catch { continue }
  for (const f of files) {
    const slug = f.replace(/\.md$/, '')
    if (docs.has(slug) && statSync(join(dir, f)).size <= docs.get(slug).size) continue
    const md = readFileSync(join(dir, f), 'utf8').split('\n').filter((l) => !/^> (Mastra docs are the canonical|Discover all available pages)/.test(l)).join('\n').trim()
    docs.set(slug, { slug, size: statSync(join(dir, f)).size, name: /^#\s+(.+)$/m.exec(md)?.[1]?.trim() ?? slug, body: md.replace(/^#\s+.+\n?/m, '').trim() })
  }
}
export const pages = [...docs.values()].sort((a, b) => a.slug.localeCompare(b.slug))
