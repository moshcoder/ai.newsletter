/**
 * "What we built since the last issue": a short, public changelog of what
 * Profullstack shipped between the previous AI News Daily issue and this one.
 *
 * Source: GitHub search for merged, PUBLIC pull requests in the profullstack and
 * moshcoder orgs since the previous issue went out (24 h if there is none).
 * Private repos never match `is:public`, so nothing internal leaks. Bot PRs,
 * chores/tests/CI/docs/deps and infrastructure-only titles are dropped; the
 * rest is grouped by product, features first, a few lines per product.
 *
 * Works without a token (one unauthenticated search a day is well inside
 * GitHub's limit); GITHUB_TOKEN / GH_TOKEN is used when present.
 */

export type BuiltItem = { product: string; title: string; url: string; kind: 'feat' | 'release' | 'fix' | 'other' }

type SearchItem = { title: string; html_url: string; repository_url: string; user?: { login?: string; type?: string } }

const ORGS = (process.env.AI_BUILT_ORGS ?? 'profullstack,moshcoder').split(',').map((s) => s.trim()).filter(Boolean)

/** Repo name -> how readers know the product. Unknown repos use the repo name. */
const PRODUCT: Record<string, string> = {
  c0mpute: 'c0mpute',
  coinpayportal: 'CoinPay',
  'crawlproof.com': 'CrawlProof',
  'rssamplifier.com': 'RSSAmp',
  mynaposter: 'myna',
  outreachgraph: 'OutreachGraph',
  'w3bs.org': 'W3BS',
  bl0ggers: 'bl0ggers',
  'ai.newsletter': 'AI News Daily',
  'pit.world': 'pit.world',
  tavi: 'Tavi',
  'niche-db': 'NicheDB',
  ugig: 'ugig.net',
  'ugig.net': 'ugig.net',
  threatcrush: 'ThreatCrush',
  bufferoverride: 'BufferOverride',
  pairux: 'PairUX',
  logicsrc: 'LogicSRC',
}

/** Repos whose PRs are plumbing (edge configs, fleet scripts), never news. */
const SKIP_REPOS = new Set((process.env.AI_BUILT_SKIP_REPOS ?? 'cli-tools,dotfiles,fleet,skills,profullstack-web').split(',').map((s) => s.trim()))

const SKIP_PREFIX = /^(chore|test|tests|ci|build|docs|doc|style|refactor|perf|deps|revert|wip|merge)(\([^)]*\))?!?:/i
const SKIP_WORDS = /\b(dev2|vienna|edge|caddy|nginx|vault|secret|secrets|token|mnemonic|private key|seed phrase|harden|exploit|cve|vuln\w*|security|leak\w*|incident|dependabot|bump|re-sign|lockfile|smoke test)\b/i

export function productName(repoUrl: string): string {
  const repo = repoUrl.split('/').pop() ?? repoUrl
  return PRODUCT[repo] ?? repo
}

/** "feat(fleet): c0mpute.com/fleet, the live view" -> kind feat, "c0mpute.com/fleet, the live view". */
export function cleanTitle(raw: string): { kind: BuiltItem['kind']; title: string } {
  const t = raw.trim().replace(/\s*\(#\d+\)\s*$/, '')
  const m = /^([a-z]+)(\([^)]*\))?!?:\s*(.+)$/i.exec(t)
  let kind: BuiltItem['kind'] = 'other'
  let title = t
  if (m) {
    const type = m[1]!.toLowerCase()
    kind = type === 'feat' || type === 'feature' ? 'feat' : type === 'release' ? 'release' : type === 'fix' ? 'fix' : 'other'
    title = m[3]!.trim()
  }
  title = title.replace(/^v?(\d+\.\d+\.\d+)\s*[,:-]\s*/i, 'v$1: ')
  // Capitalize a plain first word only: never "C0mpute.com", "V0.3.2" or "MyNa".
  return { kind, title: /^[a-z]+(\s|,|$)/.test(title) ? title.charAt(0).toUpperCase() + title.slice(1) : title }
}

export function keep(item: SearchItem): boolean {
  const login = item.user?.login ?? ''
  if (item.user?.type === 'Bot' || /\[bot\]$/.test(login)) return false
  const repo = item.repository_url.split('/').pop() ?? ''
  if (SKIP_REPOS.has(repo)) return false
  if (SKIP_PREFIX.test(item.title.trim())) return false
  if (SKIP_WORDS.test(item.title)) return false
  return true
}

const RANK: Record<BuiltItem['kind'], number> = { feat: 0, release: 1, fix: 2, other: 3 }

/** Group by product (busiest first), features before fixes, at most `perProduct` lines each. */
export function selectBuilt(items: SearchItem[], perProduct = 3, maxProducts = 6): BuiltItem[] {
  const byProduct = new Map<string, BuiltItem[]>()
  const seen = new Set<string>()
  for (const item of items) {
    if (!keep(item)) continue
    const { kind, title } = cleanTitle(item.title)
    const product = productName(item.repository_url)
    const dedupe = `${product}:${title.toLowerCase().replace(/^v\d+\.\d+\.\d+:\s*/, '')}`
    if (seen.has(dedupe) || title.length < 8) continue
    seen.add(dedupe)
    const list = byProduct.get(product) ?? []
    list.push({ product, title, url: item.html_url, kind })
    byProduct.set(product, list)
  }
  return [...byProduct.entries()]
    .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
    .slice(0, maxProducts)
    .flatMap(([, list]) => list.sort((a, b) => RANK[a.kind] - RANK[b.kind]).slice(0, perProduct))
}

export async function fetchBuilt(sinceIso: string, fetchImpl: typeof fetch = fetch): Promise<BuiltItem[]> {
  const since = new Date(sinceIso)
  if (Number.isNaN(since.getTime())) return []
  const q = [...ORGS.map((o) => `org:${o}`), 'is:pr', 'is:merged', 'is:public', `merged:>=${since.toISOString().replace(/\.\d{3}Z$/, 'Z')}`].join(' ')
  const token = process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN
  const res = await fetchImpl(`https://api.github.com/search/issues?q=${encodeURIComponent(q)}&sort=updated&order=desc&per_page=100`, {
    headers: { accept: 'application/vnd.github+json', 'user-agent': 'ai-news-daily', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    signal: AbortSignal.timeout(20_000),
  })
  if (!res.ok) throw new Error(`GitHub search returned ${res.status}`)
  const body = (await res.json()) as { items?: SearchItem[] }
  return selectBuilt(body.items ?? [])
}

export const BUILT_HEADING = 'What we built since the last issue'

/** Markdown for the plain body and the read-online copy. Empty when nothing shipped. */
export function builtMarkdown(items: BuiltItem[]): string {
  if (!items.length) return ''
  const groups = new Map<string, BuiltItem[]>()
  for (const item of items) groups.set(item.product, [...(groups.get(item.product) ?? []), item])
  const lines = [...groups.entries()].map(([product, list]) =>
    `- **${product}**: ${list.map((i) => `[${i.title.replace(/[[\]]/g, '')}](${i.url})`).join('; ')}`)
  return `### ${BUILT_HEADING}\n\nWhat the Profullstack team shipped since yesterday's email, straight from our public repos.\n\n${lines.join('\n')}`
}
