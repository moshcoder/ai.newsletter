import { describe, expect, test } from 'bun:test'
import { builtMarkdown, cleanTitle, fetchBuilt, selectBuilt } from '../src/built.ts'
import { buildEmailLayouts } from '../src/newsletter-email.ts'
import { buildBody, builtSince, type Issue } from '../src/profullstack-send.ts'

const item = (title: string, repo: string, login = 'ralyodio', n = 1) => ({
  title, html_url: `https://github.com/profullstack/${repo}/pull/${n}`, repository_url: `https://api.github.com/repos/profullstack/${repo}`, user: { login, type: login.endsWith('[bot]') ? 'Bot' : 'User' },
})

const SAMPLE = [
  item('fix(wallet): USDC and USDT payments on Solana are built and checked', 'coinpayportal', 'ralyodio', 1),
  item('feat(fleet): c0mpute.com/fleet, the live view of your machines', 'c0mpute', 'ralyodio', 2),
  item('release: v0.3.220, a low disk no longer throws away finished jobs', 'c0mpute', 'ralyodio', 3),
  item('fix(worker): a low disk no longer throws away finished jobs', 'c0mpute', 'ralyodio', 4),
  item('chore(deps): bump axios from 1.20.0 to 1.22.0', 'coinpayportal', 'dependabot[bot]', 5),
  item('dev2 edge: Proofline moves to proofline.pwa.pit.world', 'cli-tools', 'ralyodio', 6),
  item('test(desktop): smoke test the running app in CI', 'c0mpute', 'ralyodio', 7),
  item('feat: harden x402 proofs against replay', 'coinpayportal', 'ralyodio', 8),
  item('feat(desktop): limits for this machine', 'c0mpute', 'ralyodio', 9),
  item('feat(fleet): fleet peers', 'c0mpute', 'ralyodio', 10),
]

describe('built since the last issue', () => {
  test('cleanTitle strips conventional prefixes and formats releases', () => {
    expect(cleanTitle('feat(fleet): the live view (#12)')).toEqual({ kind: 'feat', title: 'The live view' })
    expect(cleanTitle('release: v0.3.220, a low disk')).toEqual({ kind: 'release', title: 'v0.3.220: a low disk' })
    expect(cleanTitle('Web wallet: prove ownership').kind).toBe('other')
  })

  test('drops bots, chores, tests, plumbing repos and security wording; features first; capped per product', () => {
    const out = selectBuilt(SAMPLE)
    const titles = out.map((i) => i.title)
    expect(titles.some((t) => /axios|Proofline|smoke|harden/i.test(t))).toBe(false)
    const c0 = out.filter((i) => i.product === 'c0mpute')
    expect(c0).toHaveLength(3)
    expect(c0.every((i) => i.kind === 'feat')).toBe(true)
    expect(out.find((i) => i.product === 'CoinPay')?.title).toMatch(/USDC/)
  })

  test('markdown groups by product with links', () => {
    const md = builtMarkdown(selectBuilt(SAMPLE))
    expect(md).toContain('### What we built since the last issue')
    expect(md).toContain('- **c0mpute**: [')
    expect(md).toContain('https://github.com/profullstack/coinpayportal/pull/1')
    expect(builtMarkdown([])).toBe('')
  })

  test('fetchBuilt asks GitHub only for merged public PRs since the date', async () => {
    let asked = ''
    const fake = (async (url: string) => { asked = decodeURIComponent(String(url)); return new Response(JSON.stringify({ items: SAMPLE })) }) as unknown as typeof fetch
    const out = await fetchBuilt('2026-12-23T14:00:05.123Z', fake)
    expect(asked).toContain('is:public')
    expect(asked).toContain('is:merged')
    expect(asked).toContain('org:profullstack')
    expect(asked).toContain('merged:>=2026-12-23T14:00:05Z')
    expect(out.length).toBeGreaterThan(0)
  })

  const issue: Issue = { slug: 'x', title: 'T', excerpt: 'E', markdown: '## Top story\n- **A**: b', image_url: null, published_at: '2026-12-24T14:00:00Z', previous_published_at: '2026-12-23T14:00:00Z' }

  test('builtSince never blocks the send on a GitHub failure', async () => {
    const broken = (async () => new Response('nope', { status: 503 })) as unknown as typeof fetch
    expect(await builtSince(issue, broken)).toEqual([])
  })

  test('builtSince caps the window at a week', async () => {
    let asked = ''
    const fake = (async (url: string) => { asked = decodeURIComponent(String(url)); return new Response(JSON.stringify({ items: [] })) }) as unknown as typeof fetch
    await builtSince({ ...issue, previous_published_at: '2026-11-01T00:00:00Z' }, fake)
    expect(asked).toContain('merged:>=2026-12-17T14:00:00Z')
  })

  test('section appears in every email layout, the text part and the markdown body', () => {
    const built = selectBuilt(SAMPLE)
    const layouts = buildEmailLayouts({ ...issue, built })
    for (const layout of layouts) {
      expect(layout.html).toContain('What we built since the last issue')
      expect(layout.html).toContain('https://github.com/profullstack/c0mpute/pull/2')
      expect(layout.text).toContain('What we built since the last issue')
    }
    expect(buildBody({ ...issue, built }, '')).toContain('What we built since the last issue')
    expect(buildEmailLayouts(issue)[0]!.html).not.toContain('What we built')
  })
})

test('brand and domain first words keep their case', () => {
  expect(cleanTitle('feat(fleet): c0mpute.com/fleet, the live view').title).toBe('c0mpute.com/fleet, the live view')
  expect(cleanTitle('fix: wait 10s').title).toBe('Wait 10s')
})
