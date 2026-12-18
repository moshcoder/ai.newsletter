import { describe, expect, it } from 'bun:test'
import { buildBody, pacificDate, partitionRecipients, runCohortSends, selectEmailLayouts, subscriberEmails } from '../src/profullstack-send'
import { buildEmailLayouts } from '../src/newsletter-email'
import { parseRss } from '../src/sources'

describe('profullstack-users send', () => {
  const issue = {
    slug: 'ai-news-2026-12-04',
    title: 'Models [and] tools',
    excerpt: null,
    markdown: '## Top story\nSomething shipped.',
    image_url: 'https://ai.newsletter.pit.world/img/ai-news-2026-12-04.jpg',
    published_at: '2026-12-04T14:00:00Z',
  }

  it('links the web copy, explains why they get it, and appends the promo block', () => {
    const body = buildBody(issue, '### More tools from Profullstack\n- x')
    expect(body).toContain('https://ai.bl0ggers.com/issues/ai-news-2026-12-04?utm_source=profullstack-users')
    expect(body).toContain('account with a Profullstack product')
    expect(body).toContain('unsubscribe')
    expect(body.trim().endsWith('- x')).toBe(true)
    expect(body).toContain('[![Models and tools]')
  })

  it('uses the Pacific date', () => {
    expect(pacificDate(new Date('2026-12-04T07:59:00Z'))).toBe('2026-12-03')
    expect(pacificDate(new Date('2026-12-04T14:15:00Z'))).toBe('2026-12-04')
  })

  it('splits daily cohorts so a game opt-in never receives a second daily email', () => {
    expect(partitionRecipients(['AI@example.com', 'both@example.com', 'duplicate@example.com'], ['both@example.com', 'game@example.com', 'duplicate@example.com'])).toEqual({
      aiOnly: ['ai@example.com'],
      gameOnly: ['game@example.com'],
      both: ['both@example.com', 'duplicate@example.com'],
    })
  })

  it('reads active Myna subscriber rows and excludes unsubscribed addresses', () => {
    expect(subscriberEmails(JSON.stringify({ subscribers: [
      { email: 'LIVE@example.com', active: true },
      { email: 'gone@example.com', status: 'unsubscribed' },
      { email: 'inactive@example.com', active: false },
      { email: 'bad-address' },
    ] }))).toEqual(['live@example.com'])
  })

  it('keeps safe RSS thumbnail URLs for numbered email story cards', () => {
    const [item] = parseRss('<rss><channel><item><title>AI launch</title><link>https://example.com/story</link><pubDate>Fri, 04 Dec 2026 14:00:00 GMT</pubDate><media:thumbnail url="https://cdn.example.com/photo.jpg" /></item></channel></rss>', 'test')
    expect(item?.image_url).toBe('https://cdn.example.com/photo.jpg')
    const [unsafe] = parseRss('<rss><channel><item><title>AI launch</title><link>https://example.com/story</link><pubDate>Fri, 04 Dec 2026 14:00:00 GMT</pubDate><media:thumbnail url="http://cdn.example.com/photo.jpg" /></item></channel></rss>', 'test')
    expect(unsafe?.image_url).toBeUndefined()
  })

  it('builds three table-based theme layouts with images, issue links, and the email sections', () => {
    const layouts = buildEmailLayouts({
      slug: 'daily-test', title: 'Models and tools', excerpt: 'A compact tour of today’s releases.',
      markdown: '## Spotted and shipped\n- **Acme**: A new model [[acme.com]](https://acme.com/news) <!-- newsletter-image:https://cdn.acme.com/story.jpg -->\n\n## Tools and MCP servers\n- **Toolbox**: A new way to inspect repositories [[tools.dev]](https://tools.dev/)',
      image_url: 'https://ai.bl0ggers.com/hero.jpg', published_at: '2026-12-04T14:00:00Z',
      trending: [{ title: 'Earlier issue', url: 'https://ai.bl0ggers.com/issues/older' }],
    }, undefined, '### More tools from Profullstack\n- Try the playground [here](https://profullstack.com/playground)')
    expect(layouts.map((layout) => layout.id)).toEqual(['editorial', 'split', 'midnight'])
    for (const layout of layouts) {
      expect(layout.html).toContain('role="presentation"')
      expect(layout.html).toContain('In today’s newsletter')
      expect(layout.html).toContain('Today in AI')
      expect(layout.html).toContain('A practical starting point')
      expect(layout.html).toContain('More from the archive')
      expect(layout.html).toContain('From Profullstack')
      expect(layout.html).toContain('https://profullstack.com/playground')
      expect(layout.html).toContain('https://cdn.acme.com/story.jpg')
      expect(layout.html).toContain('<img src="https://cdn.acme.com/story.jpg"')
      expect(layout.html).toContain('https://ai.bl0ggers.com/issues/daily-test')
      expect(layout.html).not.toContain('<script')
    }
  })

  it('uses only the selected layout after a significant winner is saved', () => {
    const layouts = buildEmailLayouts({ ...issue, published_at: '2026-12-04T14:00:00Z' })
    expect(selectEmailLayouts(layouts, 'midnight').map((layout) => layout.id)).toEqual(['midnight'])
    expect(selectEmailLayouts(layouts, 'look:split').map((layout) => layout.id)).toEqual(['editorial', 'split', 'midnight'])
    expect(selectEmailLayouts(layouts, null)).toHaveLength(3)
  })

  it('skips the date deck before the first section instead of turning it into story one', () => {
    const layouts = buildEmailLayouts({
      ...issue, published_at: '2026-12-04T14:00:00Z',
      markdown: '*Friday, December 4 · What shipped in AI today.*\n\n## Top story\n- **Acme**: A release [[acme.com]](https://acme.com/story)',
    })
    expect(layouts[0]?.html).not.toContain('What shipped in AI today.')
    expect(layouts[0]?.html).toContain('Acme')
  })

  it('uses first-party click and open links for each variant when tracking is enabled', () => {
    const htmlLayouts = buildEmailLayouts({ ...issue, markdown: '## Spotted and shipped\n- **Acme**: News [[acme.com]](https://acme.com/news)', published_at: '2026-12-04T14:00:00Z' }, {
      origin: 'https://ai.bl0ggers.com', experimentId: '10000000-0000-4000-8000-000000000001',
      linkMap: { 'https://acme.com/news': '20000000-0000-4000-8000-000000000001', 'https://ai.bl0ggers.com/issues/ai-news-2026-12-04': '20000000-0000-4000-8000-000000000002' },
    })
    expect(htmlLayouts[0]?.html).toContain('click?l=20000000-0000-4000-8000-000000000001&amp;v=A')
    expect(htmlLayouts[1]?.html).toContain('open?e=10000000-0000-4000-8000-000000000001&amp;v=B')
    expect(htmlLayouts[2]?.html).toContain('v=C')
    expect(htmlLayouts[0]?.html).toContain('{{newsletter.messageId}}')
  })
})

describe('runCohortSends', () => {
  it('still sends the games cohort when the AI split fails', async () => {
    const calls: string[] = []
    const result = await runCohortSends([
      { name: 'AI-only', enabled: true, send: async () => { calls.push('ai'); throw new Error('BL0GGERS_API_KEY is not set') } },
      { name: 'games-only', enabled: true, send: async () => { calls.push('games'); return true } },
      { name: 'combined', enabled: true, send: async () => { calls.push('both'); return true } },
    ])
    expect(calls).toEqual(['ai', 'games', 'both'])
    expect(result.sent).toBe(2)
    expect(result.failures).toEqual(['AI-only: BL0GGERS_API_KEY is not set'])
  })

  it('skips disabled cohorts and does not count already-sent ones', async () => {
    const result = await runCohortSends([
      { name: 'AI-only', enabled: false, send: async () => { throw new Error('should not run') } },
      { name: 'games-only', enabled: true, send: async () => false },
    ])
    expect(result).toEqual({ sent: 0, failures: [] })
  })
})

describe('safeTrackingOrigin', () => {
  it('rejects the container bind and other internal origins', async () => {
    const { safeTrackingOrigin } = await import('../src/profullstack-send.ts')
    const base = 'https://ai.bl0ggers.com'
    expect(safeTrackingOrigin('https://0.0.0.0:8080', base)).toBe(base)
    expect(safeTrackingOrigin('http://ai.bl0ggers.com', base)).toBe(base)
    expect(safeTrackingOrigin('https://127.0.0.1:3000', base)).toBe(base)
    expect(safeTrackingOrigin('https://localhost', base)).toBe(base)
    expect(safeTrackingOrigin(undefined, base)).toBe(base)
    expect(safeTrackingOrigin('https://bl0ggers.com', base)).toBe('https://bl0ggers.com')
  })
})
