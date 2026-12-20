/**
 * The daily long read on ai.bl0ggers.com/blog: one subject, 800-1,200 words.
 *
 * Subject, alternating by day:
 *  - an AI-agent incident or event from nichedb's ai-incidents collection
 *    (Rogue AI Tracker, wire reports) that happened in the past week and that
 *    we have not covered yet;
 *  - otherwise a deep dive on that morning's newsletter top story.
 * The source is read in full (readm3), with up to three related reports from
 * rssamplifier, and written on c0mpute (OpenAI/Anthropic fallback). Like the
 * newsletter, the model cites by number and we insert the real links.
 *
 *   bun src/blog.ts                  today's post
 *   bun src/blog.ts --day 2026-11-20 a back post for that date (never emailed)
 *   bun src/blog.ts --dry-run
 */
import { llm } from './llm.ts'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadEnv } from './env.ts'
import { AI_WORDS, decode, normUrl, type Item } from './sources.ts'
import { dataDir, loadIssues } from './site.ts'
import { linkCitations } from './write.ts'
import { ENGLISH_RULE, isEnglish } from './lang.ts'
import { ensureArt, imageUrl } from './art.ts'
import { pacificDay, sixAmPacific } from './daily.ts'

loadEnv()

const UA = 'ai.newsletter.pit.world (+https://ai.newsletter.pit.world)'
const argv = process.argv.slice(2)
const dry = argv.includes('--dry-run')
const dayIdx = argv.indexOf('--day')
const backDay = dayIdx >= 0 ? argv[dayIdx + 1] : null

type Source = { title: string; url: string; text: string; at?: string }

async function mcp(endpoint: string, name: string, args: Record<string, unknown>, ms = 60_000): Promise<string> {
  const r = await fetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'user-agent': UA },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    signal: AbortSignal.timeout(ms),
  })
  if (!r.ok) throw new Error(`${endpoint} ${name} ${r.status}`)
  const body = await r.json()
  const text = body?.result?.content?.[0]?.text
  if (typeof text !== 'string' || body?.result?.isError) throw new Error(`${name}: ${String(text ?? JSON.stringify(body?.error)).slice(0, 200)}`)
  return text
}

async function readUrl(url: string, maxChars = 12000): Promise<string> {
  try {
    const t = await mcp('https://readm3.com/mcp', 'read_url', { url, maxChars }, 90_000)
    return t.replace(/^#[^\n]*\n+Source:[^\n]*\n+/, '').trim()
  } catch (e) {
    console.error(`[blog] could not read ${url}: ${(e as Error).message}`)
    return ''
  }
}

const coveredFile = () => join(dataDir(), 'blog-covered.json')
function covered(): Set<string> {
  return new Set(existsSync(coveredFile()) ? (JSON.parse(readFileSync(coveredFile(), 'utf8')) as string[]) : [])
}
function markCovered(url: string) {
  const s = covered()
  s.add(normUrl(url))
  writeFileSync(coveredFile(), JSON.stringify([...s], null, 1))
}

/** A fresh incident: occurred in the 7 days before `at`, not covered yet. */
async function incident(at: Date): Promise<Source | null> {
  const rows = JSON.parse(await mcp('https://nichedb.dev/mcp', 'recent_items', { collection: 'ai-incidents', limit: 100 })) as any[]
  const done = covered()
  const from = at.getTime() - 7 * 86400_000
  // the collection also carries general wire stories; keep the ones about AI, and put the
  // agent incidents (Rogue AI Tracker, each tied to a primary source) first
  const pick = rows
    .filter((r) => r?.url && r?.title && !done.has(normUrl(r.url)))
    .filter((r) => /rogueaitracker\.com/.test(r.url) || AI_WORDS.test(`${r.title} ${r.summary ?? ''}`))
    .map((r) => ({ r, t: Date.parse(r.published_at ?? ''), agent: /rogueaitracker\.com/.test(r.url) ? 1 : 0 }))
    .filter(({ t }) => Number.isFinite(t) && t >= from && t <= at.getTime())
    .sort((a, b) => b.agent - a.agent || b.t - a.t)[0]
  if (!pick) return null
  return { title: String(pick.r.title), url: String(pick.r.url), text: String(pick.r.summary ?? ''), at: pick.r.published_at }
}

/** The first link under that morning's "Top story". */
function topStory(ymd: string): Source | null {
  const issue = loadIssues().find((i) => i.slug === `ai-news-${ymd}`)
  if (!issue) return null
  const after = issue.html.split(/<h2[^>]*>\s*Top story\s*<\/h2>/i)[1] ?? issue.html
  const m = after.match(/<p>([\s\S]*?)<\/p>/)
  const href = (m?.[1] ?? after).match(/href="(https?:[^"]+)"/)?.[1]
  if (!href || covered().has(normUrl(href))) return null
  return { title: issue.title, url: href.replace(/&amp;/g, '&'), text: decode(m?.[1] ?? '') }
}

/** Up to `n` other reports on the same subject from rssamplifier, near the date. */
async function related(subject: string, at: Date, skip: string, n = 3): Promise<Source[]> {
  const words = subject
    .replace(/[^\p{L}\p{N}\s-]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 3 && !/^(with|from|that|this|their|into|over|after|about|agents?|gained|used)$/i.test(w))
    .slice(0, 5)
  if (!words.length) return []
  try {
    const r = await fetch(`https://rssamp.com/api/search?q=${encodeURIComponent(words.join(' '))}&mode=any&limit=30`, {
      headers: { 'user-agent': UA },
      signal: AbortSignal.timeout(30_000),
    })
    const body = (await r.json()) as any
    const posts: any[] = body?.posts ?? body?.results?.posts ?? []
    const lo = at.getTime() - 10 * 86400_000
    const hi = at.getTime() + 86400_000
    const out: Source[] = []
    for (const p of posts) {
      const t = Date.parse(p.publishedAt ?? '')
      if (!p.url || normUrl(p.url) === normUrl(skip) || !(t >= lo && t <= hi)) continue
      const hits = words.filter((w) => `${p.title} ${p.summary ?? ''}`.toLowerCase().includes(w.toLowerCase())).length
      if (hits < 2) continue
      out.push({ title: decode(String(p.title)), url: p.url, text: decode(String(p.summary ?? '')) })
      if (out.length >= n) break
    }
    return out
  } catch {
    return []
  }
}

export function isJunkTitle(t: string): boolean {
  return t.length < 15 || /^(TITLE|DEK|EXCERPT)\b/i.test(t) || /^<.*>$/.test(t)
}

/** A small model cites every sentence; keep each source's link once per paragraph (the last one). */
export function oncePerParagraph(markdown: string): string {
  return markdown
    .split(/\n{2,}/)
    .map((para) => {
      const links = [...para.matchAll(/ ?\[\[[^\]]*\]\]\((https?:[^)\s]+)\)/g)]
      const last = new Map<string, number>()
      for (const m of links) last.set(m[1], m.index!)
      return para.replace(/ ?\[\[[^\]]*\]\]\((https?:[^)\s]+)\)/g, (whole, url, idx) => (last.get(url) === idx ? whole : ''))
    })
    .join('\n\n')
}

function slugify(s: string): string {
  return s
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 70)
    .replace(/-[^-]*$/, (m) => (m.length < 3 ? '' : m))
}

async function main() {
  const at = backDay ? sixAmPacific(backDay) : new Date()
  const day = pacificDay(at)
  const preferIncident = Number(day.ymd.slice(-2)) % 2 === 0
  let main: Source | null = null
  let kind: 'incident' | 'deep-dive' = 'deep-dive'
  const tryIncident = async () => {
    try {
      return await incident(at)
    } catch (e) {
      console.error(`[blog] incidents: ${(e as Error).message}`)
      return null
    }
  }
  if (preferIncident) main = await tryIncident()
  if (main) kind = 'incident'
  if (!main) main = topStory(day.ymd)
  if (!main && !preferIncident) {
    main = await tryIncident()
    if (main) kind = 'incident'
  }
  if (!main) throw new Error(`no subject for ${day.ymd}: no fresh incident and no newsletter top story`)

  const body = await readUrl(main.url)
  const rel = await related(main.title, at, main.url)
  for (const r of rel.slice(0, 2)) r.text = (await readUrl(r.url, 5000)) || r.text
  const sources: Source[] = [{ ...main, text: body || main.text }, ...rel]
  console.log(`[blog] ${day.ymd} ${kind}: ${main.title} (${sources.length} sources, main ${body.length} chars)`)

  const listing = sources
    .map((s, i) => `[${i + 1}] ${s.title}\n${s.text.slice(0, i === 0 ? 9000 : 3500)}`)
    .join('\n\n---\n\n')
  const system = [
    'You write the long read for AI News Daily, a newsletter for people who build with AI.',
    'Voice: a well-sourced tech reporter. Concrete, calm, specific. No hype words, no filler, no "in conclusion", no lists of buzzwords.',
    'Use only the facts in the numbered sources. Never invent names, numbers, dates, quotes or links. If a detail is uncertain in the source, say so.',
    'Cite facts with the source number in square brackets, like [1] or [2]. Do not write URLs.',
    ENGLISH_RULE,
  ].join(' ')
  const user = `Date: ${day.long}.
${kind === 'incident' ? 'Subject: an AI-agent incident (what an AI system actually did in the world).' : "Subject: the day's top AI story, in depth."}

Sources:

${listing}

Write an 800 to 1,200 word article in exactly this shape:

TITLE: <a specific, factual headline under 90 characters>
DEK: <one sentence summary under 200 characters>

<opening paragraph: what happened, when, who, cited>

## What happened
<2-3 paragraphs of detail from the sources, cited>

## ${kind === 'incident' ? 'How it worked' : 'How it works'}
<1-2 paragraphs on the mechanism, technique or product details, cited>

## Why it matters
<1-2 paragraphs for builders and operators: the practical consequence>

## What to watch
<one short paragraph on open questions the sources leave unanswered>`

  let lastErr = ''
  for (let attempt = 1; attempt <= 3; attempt++) {
    const res = await llm({ system, user, maxTokens: 3500 }, { forcePaid: attempt === 3 && !!process.env.ANTHROPIC_API_KEY })
    // small models sometimes echo the template's <placeholder> lines: drop them, and never take one as the title
    const text = res.text
      .replace(/^```[a-z]*\n?|```$/gm, '')
      .split('\n')
      .filter((l) => !/^\s*(TITLE:|DEK:)?\s*<[^>]{6,}>\s*$/i.test(l))
      .join('\n')
      .trim()
    const parsedTitle = text.match(/^\s*TITLE:\s*(.+)$/im)?.[1]?.trim().replace(/^["*#]+|["*]+$/g, '').trim()
    // a 4B model once returned "TITLE: DEK:"; a junk title falls back to the source's own headline
    const title = parsedTitle && !isJunkTitle(parsedTitle) ? parsedTitle : main.title
    const dek = text.match(/^\s*DEK:\s*(.+)$/im)?.[1]?.trim().replace(/^["*]+|["*]+$/g, '') ?? ''
    const start = text.search(/^(?!\s*(TITLE|DEK):)\S/m)
    const rest = text
      .split('\n')
      .filter((l) => !/^\s*(TITLE|DEK):/i.test(l))
      .join('\n')
      .trim()
    const linked = linkCitations(rest, sources as unknown as Item[])
    const markdown = oncePerParagraph(linked.markdown)
    const cited = linked.cited
    const words = markdown.replace(/\[\[[^\]]*\]\]\([^)]*\)/g, '').split(/\s+/).filter(Boolean).length
    const english = isEnglish(`${title}\n${dek}\n${markdown}`)
    if (!title || start < 0 || words < 450 || cited < 1 || !english) {
      lastErr = `attempt ${attempt} (${res.provider}): title=${!!title} words=${words} cited=${cited} english=${english}`
      console.error(`[blog] ${lastErr}`)
      continue
    }
    console.log(`[blog] written by ${res.provider}/${res.model}: ${words} words, ${cited} sources`)
    const post = `*${day.long}*${kind === 'incident' ? ' · AI incident report' : ' · Deep dive'}

${markdown}

---

*Sources: ${sources.map((s, i) => `[${i + 1}] [${s.title.replace(/[[\]]/g, '')}](${s.url})`).join(' · ')}*

Get the short version every morning: [AI News Daily](https://ai.bl0ggers.com/join?utm_source=blog&utm_medium=post&utm_campaign=ai-daily), 6am Pacific. Also at [ai.newsletter.pit.world](https://ai.newsletter.pit.world/blog/).

*Written by AI on the [c0mpute](https://c0mpute.com) network from the sources above${kind === 'incident' ? ', found through [nichedb](https://nichedb.dev/c/ai-incidents)' : ''}.*`

    if (dry) {
      console.log(`\nTITLE: ${title}\nDEK: ${dek}\n\n${post}`)
      return
    }
    const slug = slugify(title) || `ai-long-read-${day.ymd}`
    const art = await ensureArt(slug, title, kind, backDay ? 0 : Date.now() + 45 * 60_000).catch((e) => {
      console.error(`[blog] art failed: ${e?.message ?? e}`)
      return null
    })
    if (art) console.log(`[blog] art: ${art}`)
    await publish({ title, dek, post, ymd: day.ymd, kind, slug, image: art ? imageUrl(slug) : undefined })
    markCovered(main.url)
    return
  }
  throw new Error(`could not write a usable post: ${lastErr}`)
}

async function publish(p: { title: string; dek: string; post: string; ymd: string; kind: string; slug: string; image?: string }) {
  const base = process.env.BL0GGERS_BASE ?? 'https://ai.bl0ggers.com'
  const key = process.env.BL0GGERS_API_KEY
  if (!key) throw new Error('BL0GGERS_API_KEY is not set')
  const payload = JSON.stringify({
    external_id: `ai-blog:${p.ymd}`,
    slug: p.slug,
    image_url: p.image,
    channel: 'blog',
    status: 'published',
    title: p.title,
    excerpt: p.dek || undefined,
    markdown: p.post,
    tags: ['ai', p.kind === 'incident' ? 'ai-incidents' : 'deep-dive', 'long-read'],
    broadcast: false,
  })
  for (let attempt = 1; attempt <= 5; attempt++) {
    const r = await fetch(`${base}/api/v1/posts`, {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: payload,
      signal: AbortSignal.timeout(60_000),
    }).catch(() => null)
    const body: any = r ? await r.json().catch(() => ({})) : {}
    if (r?.ok && body?.ok) {
      console.log(`[blog] ${body.data?.created === false ? 'updated' : 'published'} ${body.data?.url ?? body.data?.slug}`)
      return
    }
    if (r && r.status < 500) throw new Error(`bl0ggers ${r.status}: ${JSON.stringify(body).slice(0, 300)}`)
    console.error(`[blog] bl0ggers ${r?.status ?? 'unreachable'} (attempt ${attempt}); retrying in 60s`)
    await Bun.sleep(60_000)
  }
  throw new Error('bl0ggers kept failing')
}

if (import.meta.main) {
  main().catch((e) => {
    console.error(`[blog] FAILED: ${e?.message ?? e}`)
    process.exit(1)
  })
}
