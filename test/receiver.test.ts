import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test'

setDefaultTimeout(30_000) // builds fetch the live footers (pit.world snippet, @profullstack/footer CDN)
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createEvent, fetchHandler, generateSecret, signRequest } from '@profullstack/webhooks'

const dir = mkdtempSync(join(process.env.CLAUDE_JOB_DIR ? `${process.env.CLAUDE_JOB_DIR}/tmp` : tmpdir(), 'ainl-'))
process.env.AI_NEWSLETTER_DATA = dir

const { applyEvent } = await import('../src/ingest.ts')
const { build, loadIssues } = await import('../src/site.ts')

const secret = generateSecret()
const handler = fetchHandler({ secret, onEvent: async (e: any) => void applyEvent(e) })

function post(type: string, data: object, sign = true) {
  const event = createEvent(type, data, { source: 'https://bl0ggers.com', subject: 'post:p1' })
  const body = JSON.stringify(event)
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (sign) Object.assign(headers, signRequest({ id: event.id, body, secret }))
  return handler(new Request('http://x/webhooks/bl0ggers', { method: 'POST', headers, body }))
}

const data = (over: object = {}) => ({
  publication: { id: 'pub', slug: 'ai', title: 'AI News Daily', url: 'https://ai.bl0ggers.com' },
  post: {
    id: 'p1', slug: 'ai-news-2026-12-02', title: 'Kyber Galaxy day', excerpt: 'Nvidia goes to orbit.',
    html: '<h2>Top story</h2><p>Hello <a href="https://example.com">x</a></p>', channel: 'newsletter',
    published_at: '2026-12-02T14:00:00Z', url: 'https://ai.bl0ggers.com/issues/ai-news-2026-12-02', tags: ['ai'],
    ...over,
  },
})

afterAll(() => rmSync(dir, { recursive: true, force: true }))

test('unsigned delivery is refused', async () => {
  expect((await post('post.published', data(), false)).status).toBe(401)
  expect(loadIssues().length).toBe(0)
})

test('other publications are ignored', async () => {
  const d = data()
  ;(d.publication as any).slug = 'chovy'
  expect((await post('post.published', d)).status).toBe(204)
  expect(loadIssues().length).toBe(0)
})

test('a signed post.published lands on the mirror and in the build', async () => {
  expect((await post('post.published', data())).status).toBe(204)
  expect(loadIssues().map((i) => i.slug)).toEqual(['ai-news-2026-12-02'])
  await build(join(dir, 'site'))
  const home = readFileSync(join(dir, 'site', 'index.html'), 'utf8')
  expect(home).toContain('Kyber Galaxy day')
  const page = readFileSync(join(dir, 'site', 'issues', 'ai-news-2026-12-02', 'index.html'), 'utf8')
  expect(page).toContain('<link rel="canonical" href="https://ai.bl0ggers.com/issues/ai-news-2026-12-02">')
  expect(readFileSync(join(dir, 'site', 'feed.xml'), 'utf8')).toContain('<title>Kyber Galaxy day</title>')
})

test('a blog post lands under /blog/ and stays out of the issue archive', async () => {
  await post('post.published', data({ id: 'b1', slug: 'artex-root', title: 'ARTEX got root', channel: 'blog', url: 'https://ai.bl0ggers.com/blog/artex-root' }))
  await build(join(dir, 'site'))
  expect(existsSync(join(dir, 'site', 'blog', 'artex-root', 'index.html'))).toBe(true)
  expect(readFileSync(join(dir, 'site', 'blog', 'index.html'), 'utf8')).toContain('ARTEX got root')
  expect(readFileSync(join(dir, 'site', 'feed.xml'), 'utf8')).not.toContain('ARTEX got root')
  await post('post.deleted', data({ id: 'b1', channel: 'blog' }))
})

test('art shows up as og:image, article image and list thumbnail', async () => {
  const { ensureArt } = await import('../src/art.ts')
  expect(await ensureArt('ai-news-2026-12-02', 'Kyber Galaxy day', 'issue', 0)).toBe('procedural')
  await build(join(dir, 'site'))
  expect(existsSync(join(dir, 'site', 'img', 'ai-news-2026-12-02.jpg'))).toBe(true)
  expect(existsSync(join(dir, 'site', 'img', 'ai-news-2026-12-02.jpg.procedural'))).toBe(false)
  const page = readFileSync(join(dir, 'site', 'issues', 'ai-news-2026-12-02', 'index.html'), 'utf8')
  expect(page).toContain('og:image" content="https://ai.newsletter.pit.world/img/ai-news-2026-12-02.jpg"')
  expect(page).toContain('<img class="art" src="/img/ai-news-2026-12-02.jpg"')
  expect(readFileSync(join(dir, 'site', 'index.html'), 'utf8')).toContain('class="thumb"')
})

test('podcast posts are ignored', async () => {
  await post('post.published', data({ id: 'pod', channel: 'podcast' }))
  expect(loadIssues().some((i) => i.id === 'pod')).toBe(false)
})

test('an issue moved to a draft, or deleted, comes down', async () => {
  await post('post.updated', data({ status: 'draft' }))
  expect(loadIssues().length).toBe(0)
  await post('post.published', data())
  expect(loadIssues().length).toBe(1)
  await post('post.deleted', data())
  expect(loadIssues().length).toBe(0)
})
