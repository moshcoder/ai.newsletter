import { describe, expect, it } from 'bun:test'
import { buildBody, pacificDate } from '../src/profullstack-send'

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
})
