/**
 * Where an issue's raw material comes from: our own data, nothing paid.
 *
 *  - rssamplifier: the river of every feed filed under the AI topics (RSS).
 *  - nichedb: new model offerings + prices, new MCP servers, AI preprints,
 *    and wire news about AI, through its keyless MCP endpoint.
 *
 * Everything is cut to the last `hours` and de-duplicated by URL. A source that
 * fails is skipped (logged), so one dead feed never costs the morning issue.
 */
export type Item = {
  source: string
  section: 'news' | 'models' | 'tools' | 'research'
  title: string
  url: string
  summary: string
  at: string
  image_url?: string
}

const RSSAMP_TOPICS = 'ai,llm,machine-learning,openai,anthropic,chatgpt,generative-ai,ai-agents,claude,gemini'
const NICHEDB_MCP = 'https://nichedb.dev/mcp'
const UA = 'ai.newsletter.pit.world (+https://ai.newsletter.pit.world)'

export function decode(s: string): string {
  return decodeOnce(decodeOnce(s)) // feeds double-escape often (&amp;#8217;)
}

function decodeOnce(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim()
}

function tag(block: string, name: string): string {
  const m = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i'))
  return m ? decode(m[1]) : ''
}

function imageFromRss(block: string): string | undefined {
  const raw = block.match(/<(?:media:(?:content|thumbnail)|enclosure)\b[^>]*\burl=["']([^"']+)["'][^>]*>/i)?.[1]
    ?? block.match(/<img\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/i)?.[1]
  if (!raw) return undefined
  const url = decode(raw)
  try { return new URL(url).protocol === 'https:' ? url : undefined } catch { return undefined }
}

export function parseRss(xml: string, source: string): Item[] {
  const out: Item[] = []
  for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)) {
    const b = m[1]
    const url = tag(b, 'link')
    const title = tag(b, 'title')
    if (!url || !title) continue
    const when = Date.parse(tag(b, 'pubDate') || tag(b, 'dc:date'))
    if (!Number.isFinite(when)) continue
    out.push({ source, section: 'news', title, url, summary: tag(b, 'description').slice(0, 400), at: new Date(when).toISOString(), image_url: imageFromRss(b) })
  }
  return out
}

// Each topic's own river (200 newest) reaches further back than the combined one,
// which the busiest topics fill within a day.
const RSSAMP_SUBTOPICS = [
  'llm', 'openai', 'anthropic', 'claude', 'gemini', 'chatgpt', 'ai-agents', 'generative-ai', 'machine-learning',
  'deepseek', 'mistral', 'hugging-face', 'nvidia', 'ai-safety', 'copilot', 'mcp', 'local-llm', 'agents', 'rag',
  'ollama', 'artificial-intelligence', 'deep-learning',
]

async function rssFeed(path: string): Promise<Item[]> {
  const r = await fetch(`https://rssamp.com/topics/${path}.rss?limit=200`, {
    headers: { 'user-agent': UA },
    signal: AbortSignal.timeout(60_000),
  })
  if (!r.ok) throw new Error(`rssamp ${path} ${r.status}`)
  return parseRss(await r.text(), 'rssamplifier')
}

async function rssamp(): Promise<Item[]> {
  const all = await Promise.allSettled([RSSAMP_TOPICS, ...RSSAMP_SUBTOPICS].map(rssFeed))
  const ok = all.filter((r): r is PromiseFulfilledResult<Item[]> => r.status === 'fulfilled')
  if (!ok.length) throw new Error('every rssamp topic feed failed')
  return ok.flatMap((r) => r.value)
}

let rpcId = 0
async function nichedb(name: string, args: Record<string, unknown>): Promise<any[]> {
  try {
    return await nichedbOnce(name, args)
  } catch {
    return await nichedbOnce(name, args) // nichedb search 503s/stalls now and then; one retry
  }
}

async function nichedbOnce(name: string, args: Record<string, unknown>): Promise<any[]> {
  const r = await fetch(NICHEDB_MCP, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'user-agent': UA },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method: 'tools/call', params: { name, arguments: args } }),
    signal: AbortSignal.timeout(60_000),
  })
  if (!r.ok) throw new Error(`nichedb ${name} ${r.status}`)
  const body = await r.json()
  const text = body?.result?.content?.[0]?.text
  if (!text) throw new Error(`nichedb ${name}: ${JSON.stringify(body?.error ?? body).slice(0, 200)}`)
  const parsed = JSON.parse(text)
  return Array.isArray(parsed) ? parsed : parsed.items ?? []
}

function fromNiche(rows: any[], source: string, section: Item['section']): Item[] {
  return rows
    .filter((r) => r?.url && r?.title)
    .map((r) => ({
      source,
      section,
      title: String(r.title),
      url: String(r.url),
      summary: String(r.summary ?? '').slice(0, 400),
      image_url: validImage(r.image_url ?? r.image ?? r.thumbnail),
      // a model offering's published_at is the model's release date; updated_at is when nichedb saw it change
      at: new Date(r.updated_at ?? r.published_at ?? 0).toISOString(),
    }))
}

function validImage(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  try { return new URL(value).protocol === 'https:' ? value : undefined } catch { return undefined }
}

export const AI_WORDS =
  /\b(ai|a\.i\.|llms?|gpt|openai|anthropic|claude|gemini|deepmind|mistral|llama|qwen|deepseek|kimi|grok|copilot|chatbots?|agents?|agentic|nvidia|hugging ?face|inference|transformers?|diffusion|neural|machine learning)\b/i

export async function gather(hours = 24, now = Date.now()): Promise<Item[]> {
  const since = now - hours * 3600_000
  const jobs: [string, () => Promise<Item[]>][] = [
    ['rssamplifier', rssamp],
    ['nichedb models', async () => fromNiche(await nichedb('recent_items', { collection: 'models', limit: 60 }), 'nichedb models', 'models')],
    ['nichedb mcp', async () => fromNiche(await nichedb('recent_items', { collection: 'mcp', limit: 40 }), 'nichedb mcp', 'tools')],
    ['nichedb research', async () =>
      fromNiche(await nichedb('search_items', { q: 'large language model', collection: 'research', limit: 40 }), 'nichedb research', 'research')],
    ['nichedb news', async () =>
      fromNiche(await nichedb('search_items', { q: 'artificial intelligence', collection: 'news', limit: 60 }), 'nichedb news', 'news')],
  ]
  const results = await Promise.allSettled(jobs.map(([, f]) => f()))
  const seen = new Set<string>()
  const items: Item[] = []
  results.forEach((r, i) => {
    if (r.status === 'rejected') {
      console.error(`[sources] ${jobs[i][0]} failed: ${r.reason?.message ?? r.reason}`)
      return
    }
    for (const it of r.value) {
      const t = Date.parse(it.at)
      if (!Number.isFinite(t) || t < since || t > now) continue
      if (it.section === 'news' && !AI_WORDS.test(`${it.title} ${it.summary}`)) continue
      const key = normUrl(it.url)
      if (seen.has(key)) continue
      seen.add(key)
      items.push(it)
    }
  })
  items.sort((a, b) => b.at.localeCompare(a.at))
  return items
}

export function normUrl(u: string): string {
  return u.trim().replace(/[?#].*$/, '').replace(/\/+$/, '').toLowerCase()
}
