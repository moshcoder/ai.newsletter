import { expect, test } from 'bun:test'
import { attachStoryImages, dropRepeats, firstSentence, linkCitations, parseIssue, shortlist } from '../src/write.ts'
import { decode, parseRss } from '../src/sources.ts'
import type { Item } from '../src/sources.ts'

const it = (n: number, section: Item['section'] = 'news'): Item => ({
  source: 't', section, title: `t${n}`, url: `https://ex${n}.com/a`, summary: '', at: new Date().toISOString(),
})

test('source thumbnails are stored as email-only comments', () => {
  const item = { ...it(1), image_url: 'https://cdn.example.com/photo.jpg' }
  const markdown = '- **Acme**: A story [[ex1.com]](https://ex1.com/a)'
  const withImage = attachStoryImages(markdown, [item])
  expect(withImage).toContain('<!-- newsletter-image:https://cdn.example.com/photo.jpg -->')
  expect(withImage).not.toContain('![Story image]')
})

test('citations become real links; unknown numbers are dropped', () => {
  const r = linkCitations('A [1] and B [2][9].', [it(1), it(2)])
  expect(r.cited).toBe(2)
  expect(r.markdown).toContain('(https://ex1.com/a)')
  expect(r.markdown).toContain('(https://ex2.com/a)')
  expect(r.markdown).not.toContain('[9]')
})

test('parseIssue reads TITLE, EXCERPT and the body from the first heading', () => {
  const p = parseIssue('TITLE: A big day for open models\nEXCERPT: Things.\n\n## Top story\nX [1]')
  expect(p).toEqual({ title: 'A big day for open models', excerpt: 'Things.', body: '## Top story\nX [1]' })
  expect(parseIssue('no structure here')).toBeNull()
})

test('dropRepeats removes bullets already covered and the empty section they leave', () => {
  const md =
    '## Top story\nX [[a]](https://a.com)\n\n## New models\n- **A**: again [[a]](https://a.com)\n\n## Spotted\n- **B**: new [[b]](https://b.com)'
  const out = dropRepeats(md)
  expect(out).not.toContain('again')
  expect(out).not.toContain('## New models')
  expect(out).toContain('new [[b]]')
  expect(out).toContain('## Spotted')
})

test('firstSentence strips links', () => {
  expect(firstSentence('## Top story\nNvidia shipped a thing today. More text [[a]](https://a.com)')).toBe(
    'Nvidia shipped a thing today.',
  )
})

test('shortlist caps tools at 10', () => {
  expect(shortlist(Array.from({ length: 30 }, (_, i) => it(i, 'tools'))).length).toBe(10)
})

test('parseRss decodes double-escaped entities and skips undated items', () => {
  const xml =
    '<rss><channel><item><title>If you can&amp;#8217;t patch</title><link>https://x.com/1</link><pubDate>Wed, 02 Dec 2026 05:00:00 GMT</pubDate></item><item><title>No date</title><link>https://x.com/2</link></item></channel></rss>'
  const r = parseRss(xml, 's')
  expect(r.length).toBe(1)
  expect(r[0].title).toBe('If you can’t patch')
  expect(decode('a &amp;amp; b')).toBe('a & b')
})
