/**
 * "From our workshop": one to three Profullstack projects in each issue, next
 * to the outside news (Anthony, 2027-01-01: "talk a bit more about one-three of
 * OUR projects in the newsletter too").
 *
 * Code does the work, the model only rewords:
 *  - code picks the projects, deterministically per issue date, from the live
 *    Profullstack network list in @profullstack/cross-promo (sites that
 *    answered 200), never one the same issue's footer rotation already shows;
 *  - code reads each project's own page and keeps only its text as the facts;
 *  - a c0mpute model (house rule: c0mpute only) writes two or three sentences
 *    from those facts, and code checks them: English, no links, no number that
 *    is not in the facts, no hype words, sane length. Anything that fails is
 *    replaced by the site's own description, word for word.
 */
import { bundled, dayNumber, rotation } from '@profullstack/cross-promo'
import { llm } from './llm.ts'
import { ENGLISH_RULE, isEnglish } from './lang.ts'

export type Project = { id: string; name: string; href: string; pitch: string }
export type Featured = Project & { paragraph: string; by: 'model' | 'description'; model?: string }

export const FEATURED_HEADING = 'From our workshop'
const NEVER = new Set(['ai.newsletter.pit.world', 'bl0ggers.com', 'status.profullstack.com', 'webmail.pit.world'])
const HYPE = /\b(revolutionar\w*|game[- ]chang\w*|cutting[- ]edge|groundbreaking|unparalleled|world[- ]class|best[- ]in[- ]class|seamless\w*|supercharg\w*|unleash\w*)\b/i

/** How many projects an issue features: AI_FEATURED_COUNT, 1 to 3, default 2. */
export function featuredCount(): number {
  const n = Number(process.env.AI_FEATURED_COUNT ?? 2)
  return Math.min(3, Math.max(1, Number.isFinite(n) ? Math.round(n) : 2))
}

/** The projects for an issue date. Same date, same projects. */
export function chooseFeatured(ymd: string, count = featuredCount()): Project[] {
  const footer = new Set(rotation({ site: 'bl0ggers.com', rotate: ymd, limit: 5 }).map((p) => p.id))
  const pool = ((bundled.network ?? []) as Project[]).filter(
    (p) => p.pitch && p.pitch.length >= 40 && !NEVER.has(p.id) && !footer.has(p.id),
  )
  if (!pool.length) return []
  // A different stride from the footer rotation, so the two never march together.
  const start = (dayNumber(ymd) * count * 7 + Math.floor(pool.length / 2)) % pool.length
  const out: Project[] = []
  for (let k = 0; k < count && k < pool.length; k++) out.push(pool[(start + k) % pool.length]!)
  return out
}

const decode = (s: string) =>
  s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&nbsp;/g, ' ')

/** The readable text of a page: title, description, headings and paragraphs, capped. */
export function pageText(html: string, max = 1800): string {
  const body = html.replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, ' ')
  const parts: string[] = []
  const title = body.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]
  if (title) parts.push(title)
  const desc = body.match(/<meta[^>]+name=["']description["'][^>]*content=["']([^"']*)["']/i)?.[1]
  if (desc) parts.push(desc)
  for (const m of body.matchAll(/<(h1|h2|h3|p|li)[^>]*>([\s\S]*?)<\/\1>/gi)) {
    const t = m[2]!.replace(/<[^>]+>/g, ' ')
    if (t.trim().length > 2) parts.push(t)
  }
  const seen = new Set<string>()
  const text = parts
    .map((p) => decode(p).replace(/\s+/g, ' ').trim())
    .filter((p) => p && !seen.has(p) && (seen.add(p), true))
    .join('\n')
  return text.slice(0, max)
}

async function facts(p: Project): Promise<string> {
  try {
    const res = await fetch(p.href, {
      headers: { 'user-agent': 'Mozilla/5.0 (compatible; ai-news-daily/1.0; +https://ai.newsletter.pit.world)', accept: 'text/html' },
      signal: AbortSignal.timeout(15_000),
    })
    const text = res.ok ? pageText(await res.text()) : ''
    return [p.pitch, text].filter(Boolean).join('\n')
  } catch {
    return p.pitch
  }
}

/** Why a model paragraph cannot be used, or null when it can. */
export function rejectReason(text: string, facts: string): string | null {
  if (text.length < 80) return 'too short'
  if (text.length > 520) return 'too long'
  if (/https?:\/\/|www\.|\]\(/i.test(text)) return 'has a link'
  if (!isEnglish(text)) return 'not English'
  if (HYPE.test(text)) return 'hype word'
  if (/\b(use|with|promo|discount|coupon) code\b|\bcoupon\b|\bsign up (now|today)\b/i.test(text)) return 'sales pitch or code'
  if (/^(sure|here is|here's|certainly)\b/i.test(text)) return 'chat preamble'
  const have = new Set(facts.match(/\d+(?:[.,]\d+)?/g) ?? [])
  const invented = (text.match(/\d+(?:[.,]\d+)?/g) ?? []).filter((n) => !have.has(n))
  if (invented.length) return `numbers not in the facts: ${invented.join(', ')}`
  return null
}

const reEsc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export function clean(text: string, name?: string): string {
  let out = text
    .replace(/[*_`#]+/g, '') // small models echo headings and bold; the section adds its own
    .replace(/^\s*(from our workshop|note)\s*[:.\-]?\s*/i, '')
    .replace(/^["'\s]+|["'\s]+$/g, '')
    .replace(/\s*[\u2014\u2013]\s*/g, ', ')
    .replace(/\s+/g, ' ')
    .trim()
  // "**Name** Name is ..." loses its bold above and reads "Name Name is ...".
  if (name) out = out.replace(new RegExp(`^${reEsc(name)}\\s*[:.,-]?\\s+(?=${reEsc(name)}\\b)`, 'i'), '')
  return out
}

async function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let t: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([p, new Promise<T>((_, rej) => (t = setTimeout(() => rej(new Error('timeout')), ms)))])
  } finally {
    clearTimeout(t)
  }
}

export async function describe(p: Project, opts: { write?: typeof llm; tries?: number; timeoutMs?: number } = {}): Promise<Featured> {
  const write = opts.write ?? llm
  const f = await facts(p)
  const system = [
    'You write the "From our workshop" notes in AI News Daily, a newsletter for builders.',
    'Write two or three plain sentences about one product: what it does and who it is for.',
    'Use only the facts you are given. Never add a number, price, feature, customer or claim that is not in the facts.',
    'No links, no hype words, no exclamation marks, no discount codes or calls to action, no first sentence like "Here is". Under 60 words.',
    ENGLISH_RULE,
  ].join(' ')
  const user = `Product: ${p.name}\nFacts from its own website:\n${f}\n\nWrite the note now, two or three sentences, nothing else.`
  for (let i = 1; i <= (opts.tries ?? 2); i++) {
    try {
      const r = await withTimeout(write({ system, user, maxTokens: 220 }), opts.timeoutMs ?? 120_000)
      const text = clean(r.text, p.name)
      const why = rejectReason(text, f)
      if (!why) return { ...p, paragraph: text, by: 'model', model: `${r.provider}/${r.model}` }
      console.error(`[featured] ${p.id} try ${i}: ${why}`)
    } catch (e) {
      console.error(`[featured] ${p.id} try ${i}: ${e instanceof Error ? e.message : e}`)
    }
  }
  return { ...p, paragraph: clean(p.pitch), by: 'description' }
}

function utm(href: string): string {
  try {
    const u = new URL(href)
    u.searchParams.set('utm_source', 'ai-news-daily')
    u.searchParams.set('utm_medium', 'newsletter')
    u.searchParams.set('utm_campaign', 'featured')
    return u.toString()
  } catch {
    return href
  }
}

export function featuredMarkdown(items: Featured[]): string {
  if (!items.length) return ''
  return `## ${FEATURED_HEADING}\n${items.map((f) => `- **[${f.name.replace(/[[\]]/g, '')}](${utm(f.href)})**: ${f.paragraph}`).join('\n')}`
}

/** Put the section right after the top story, so it stays inside the email's story cards. */
export function insertFeatured(issueMarkdown: string, section: string): string {
  if (!section) return issueMarkdown
  const m = /^## (?!Top story\b).+$/im.exec(issueMarkdown)
  const top = /^## Top story\b/im.test(issueMarkdown)
  if (!top || !m) return `${issueMarkdown.trim()}\n\n${section}`
  return `${issueMarkdown.slice(0, m.index).trimEnd()}\n\n${section}\n\n${issueMarkdown.slice(m.index)}`
}

export async function featuredSection(ymd: string, opts: { write?: typeof llm } = {}): Promise<{ markdown: string; items: Featured[] }> {
  if (process.env.AI_FEATURED === '0') return { markdown: '', items: [] }
  const items: Featured[] = []
  for (const p of chooseFeatured(ymd)) items.push(await describe(p, opts))
  return { markdown: featuredMarkdown(items), items }
}
