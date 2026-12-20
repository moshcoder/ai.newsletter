/**
 * Turns the day's items into an issue: a scoop-style AI news brief in the
 * manner of feature-spotting sites (what shipped, what was spotted, why it
 * matters), never a press-release rewrite.
 *
 * c0mpute first, OpenAI/Anthropic as the fallback (house rule), through
 * @profullstack/ai-providers. The model never writes a URL: it cites items by
 * number, [12], and we put the real link in. A citation outside the list is
 * dropped, so the issue can only link to things we actually gathered.
 */
import { llm } from './llm.ts'
import { ENGLISH_RULE, foreignRatio, isEnglish } from './lang.ts'
import type { Item } from './sources.ts'

export type Issue = { title: string; excerpt: string; markdown: string; provider: string; model: string; cited: number }

const PER_SECTION = { models: 15, research: 12, news: 45, tools: 10 } as const

/** Pick what goes in the prompt: newest first, capped per section, numbered from 1. */
export function shortlist(items: Item[]): Item[] {
  const out: Item[] = []
  for (const section of ['models', 'research', 'news', 'tools'] as const) {
    out.push(...items.filter((i) => i.section === section).slice(0, PER_SECTION[section]))
  }
  return out
}

export function promptFor(list: Item[], day: string): { system: string; user: string } {
  const lines = list.map(
    (it, i) => `[${i + 1}] (${it.section}) ${it.title}${it.summary ? ` :: ${it.summary.slice(0, 180)}` : ''}`,
  )
  const system = [
    'You are the editor of AI News Daily, a morning email about what shipped in AI in the last 24 hours.',
    'Voice: a sharp industry insider who spots things early. Short, concrete, no hype words, no filler, no "in conclusion".',
    'Lead with what changed and why a builder should care. Prefer new models, product features, launches, pricing and tools over opinion pieces and markets chatter.',
    'Never invent facts, numbers, names or links. Use only the numbered items you are given.',
    'Cite every claim with the item number in square brackets, like [3] or [3][7]. Do not write any URLs.',
    'Skip items that are not about AI. Skip duplicates. It is fine to leave items out.',
    ENGLISH_RULE,
  ].join(' ')
  const user = `Today is ${day}. Here are today's items:

${lines.join('\n')}

Write the issue in exactly this shape:

TITLE: <a specific headline naming the day's biggest story, under 90 characters>
EXCERPT: <one sentence teaser, under 200 characters>

## Top story
<2-3 sentences on the single most important item, cited>

## New models
- **<model or lab>**: <one line on what is new and why it matters> [n]
(3-6 bullets; leave this section out if no model items)

## Spotted and shipped
- **<product or company>**: <one line> [n]
(5-10 bullets of product features, launches, funding and policy moves)

## Tools and MCP servers
- **<name>**: <one line on what it does> [n]
(2-5 bullets; leave out if none are worth it)

## Research worth a look
- **<paper topic>**: <one line> [n]
(2-4 bullets; leave out if none)

## One more thing
<one or two sentences on a quirky or forward-looking item> [n]`
  return { system, user }
}

/** Replace [n] with markdown links to the real items; drop numbers we never gave. */
export function linkCitations(text: string, list: Item[]): { markdown: string; cited: number } {
  const used = new Set<number>()
  const markdown = text.replace(/\[(\d{1,3})\](?!\()/g, (_, n) => {
    const i = Number(n) - 1
    const it = list[i]
    if (!it) return ''
    used.add(i)
    return ` [[${host(it.url)}]](${it.url})`
  })
  return { markdown: markdown.replace(/ +\n/g, '\n').replace(/ {2,}/g, ' ').replace(/ \[\[/g, ' [['), cited: used.size }
}

function host(u: string): string {
  try {
    return new URL(u).hostname.replace(/^www\./, '')
  } catch {
    return 'source'
  }
}

export function parseIssue(raw: string): { title: string; excerpt: string; body: string } | null {
  const text = raw.replace(/^```[a-z]*\n?|```$/gm, '').trim()
  const title = text.match(/^\s*TITLE:\s*(.+)$/im)?.[1]?.trim().replace(/^["*]+|["*]+$/g, '')
  const excerpt = text.match(/^\s*EXCERPT:\s*(.+)$/im)?.[1]?.trim().replace(/^["*]+|["*]+$/g, '')
  const start = text.search(/^##\s/m)
  if (!title || start < 0 || title.length < 15 || /^(TITLE|DEK|EXCERPT)\b/i.test(title) || /^<.*>$/.test(title)) return null
  return { title: title.slice(0, 120), excerpt: (excerpt ?? '').slice(0, 300), body: text.slice(start).trim() }
}

export async function writeIssue(items: Item[], day: string): Promise<Issue> {
  const list = shortlist(items)
  if (list.length < 8) throw new Error(`only ${list.length} items in the last day; not enough for an issue`)
  const { system, user } = promptFor(list, day)
  let lastErr = ''
  for (let attempt = 1; attempt <= 3; attempt++) {
    const res = await llm({ system, user, maxTokens: 2500 }, { forcePaid: attempt === 3 && !!process.env.ANTHROPIC_API_KEY })
    const parsed = parseIssue(res.text)
    if (!parsed) {
      lastErr = `attempt ${attempt} (${res.provider}): no TITLE/sections`
      console.error(`[write] ${lastErr}`)
      continue
    }
    const english = `${parsed.title}\n${parsed.excerpt}\n${parsed.body}`
    if (!isEnglish(english)) {
      lastErr = `attempt ${attempt} (${res.provider}): not English (${Math.round(foreignRatio(english) * 100)}% non-Latin letters)`
      console.error(`[write] ${lastErr}`)
      continue
    }
    const linked = linkCitations(parsed.body, list)
    const markdown = attachStoryImages(linked.markdown, list)
    const { cited } = linked
    if (cited < 6 || markdown.length < 700) {
      lastErr = `attempt ${attempt} (${res.provider}): only ${cited} citations / ${markdown.length} chars`
      console.error(`[write] ${lastErr}`)
      continue
    }
    const body = dropRepeats(markdown)
    const excerpt = parsed.excerpt || firstSentence(body)
    return { title: parsed.title, excerpt, markdown: body, provider: res.provider, model: res.model, cited }
  }
  throw new Error(`could not write a usable issue: ${lastErr}`)
}

/** Keep source thumbnails in Markdown comments: web pages omit them; email cards can read them. */
export function attachStoryImages(markdown: string, list: Item[]): string {
  let out = markdown
  for (const item of list) {
    if (!item.image_url || !out.includes(`](${item.url})`)) continue
    out = out.replace(`](${item.url})`, `](${item.url}) <!-- newsletter-image:${item.image_url} -->`)
  }
  return out
}

/** Drop a bullet whose every link already appeared earlier (small models repeat the top story in each section). */
export function dropRepeats(markdown: string): string {
  const seen = new Set<string>()
  const out: string[] = []
  for (const line of markdown.split('\n')) {
    const links = [...line.matchAll(/\]\((https?:[^)\s]+)\)/g)].map((m) => m[1])
    if (/^\s*[-*] /.test(line) && links.length && links.every((u) => seen.has(u))) continue
    links.forEach((u) => seen.add(u))
    out.push(line)
  }
  // a section left with a heading and nothing under it goes too
  return out
    .join('\n')
    .replace(/^## [^\n]+\n+(?=## |$(?![\s\S]))/gm, '')
    .trim()
}

/** The first sentence of the first paragraph, links stripped, as a teaser. */
export function firstSentence(markdown: string): string {
  const para = markdown.split('\n').find((l) => l.trim() && !l.startsWith('#') && !/^\s*[-*] /.test(l)) ?? ''
  const plain = para.replace(/\s*\[\[[^\]]*\]\]\([^)]*\)/g, '').replace(/[*_`]/g, '').trim()
  const m = plain.match(/^.{20,220}?[.!?](?=\s|$)/)
  return (m ? m[0] : plain.slice(0, 200)).trim()
}
