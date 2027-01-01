/**
 * The 6am Pacific run: gather the last 24 hours, write the issue, publish it
 * as a newsletter issue on ai.bl0ggers.com (which emails the subscribers and
 * fires the webhook that mirrors it to ai.newsletter.pit.world).
 *
 *   bun src/daily.ts             publish today's issue (idempotent per day)
 *   bun src/daily.ts --dry-run   print it, publish nothing
 *   bun src/daily.ts --draft     save as a draft on bl0ggers, no email
 *
 * Env (see deploy/env.example): BL0GGERS_API_KEY, BL0GGERS_BASE, and the
 * @profullstack/ai-providers keys (C0MPUTE_API_KEY first, OpenAI/Anthropic fallback).
 */
import { loadEnv } from './env.ts'
import { gather } from './sources.ts'
import { writeIssue } from './write.ts'
import { ensureArt, imageUrl } from './art.ts'
import { draftDailyRound, publishDailyRound } from './games-daily.ts'
import { featuredSection, insertFeatured } from './featured.ts'

loadEnv()

const args = new Set(process.argv.slice(2))
const dry = args.has('--dry-run')
const draft = args.has('--draft')
// --day YYYY-MM-DD: a back issue for that date, written from the 24h before 06:00 Pacific
// that morning (14:00 UTC in PST months). Back issues never email anyone.
const dayIdx = process.argv.indexOf('--day')
const backDay = dayIdx > 0 ? process.argv[dayIdx + 1] : null
if (backDay && !/^\d{4}-\d{2}-\d{2}$/.test(backDay)) throw new Error('--day wants YYYY-MM-DD')

/** 06:00 America/Los_Angeles on a calendar date, as a Date. */
export function sixAmPacific(ymd: string): Date {
  for (const offset of [8, 7]) {
    const d = new Date(`${ymd}T${String(6 + offset).padStart(2, '0')}:00:00Z`)
    if (msUntilPacific(6, 0, d) === 0) return d
  }
  return new Date(`${ymd}T14:00:00Z`)
}

export function pacificDay(now = new Date()): { ymd: string; long: string } {
  const tz = 'America/Los_Angeles'
  const ymd = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)
  const long = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }).format(now)
  return { ymd, long }
}

/** Milliseconds from now until hh:mm today in Los Angeles (negative once it has passed). */
export function msUntilPacific(hh: number, mm: number, now = new Date()): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' })
      .formatToParts(now)
      .map((p) => [p.type, Number(p.value)]),
  ) as Record<string, number>
  const nowSec = (parts.hour % 24) * 3600 + parts.minute * 60 + parts.second
  return (hh * 3600 + mm * 60 - nowSec) * 1000 - now.getMilliseconds()
}

const SITE = 'https://ai.newsletter.pit.world'
const JOIN = 'https://ai.bl0ggers.com/join?utm_source=newsletter&utm_medium=email&utm_campaign=ai-daily'

async function main() {
  const at = backDay ? sixAmPacific(backDay) : new Date()
  const day = pacificDay(at)
  const t0 = Date.now()
  const items = await gather(24, at.getTime())
  console.log(`[daily] ${day.ymd}: ${items.length} items gathered in ${((Date.now() - t0) / 1000).toFixed(1)}s`)

  const issue = await writeIssue(items, day.long)
  console.log(`[daily] written by ${issue.provider}/${issue.model}, ${issue.cited} sources, ${issue.markdown.length} chars`)

  // 1-3 of our own projects, picked by code, worded on c0mpute from their own pages, checked.
  const featured = await featuredSection(day.ymd).catch((e) => {
    console.error(`[daily] featured projects skipped: ${e?.message ?? e}`)
    return { markdown: '', items: [] }
  })
  for (const f of featured.items) console.log(`[daily] featured ${f.id} (${f.by}${f.model ? ` ${f.model}` : ''})`)
  const issueBody = insertFeatured(issue.markdown, featured.markdown)

  if (!dry && !draft && !backDay) {
    try {
      const round = await draftDailyRound(day.ymd)
      const created = await publishDailyRound(round)
      console.log(`[daily] games round ${created ? 'published' : 'already published'} for ${day.ymd} via ${round.provider}/${round.model}`)
    } catch (error) {
      console.error(`[daily] games round unavailable: ${error instanceof Error ? error.message : 'generation or publish failed'}`)
    }
  }

  const markdown = `*${day.long}* · What shipped in AI in the last 24 hours.

${issueBody}

---

Forwarded this? [Get AI News Daily every morning at 6am Pacific](${JOIN}). Read every issue at [ai.newsletter.pit.world](${SITE}) or [ai.bl0ggers.com](https://ai.bl0ggers.com/issues). Got a launch or a tip? [Send it in](https://ai.bl0ggers.com/submit).

*Written by AI on the [c0mpute](https://c0mpute.com) network from public sources gathered by [rssamplifier](https://rssamp.com) and [nichedb](https://nichedb.dev). Every item links to its source.*`

  if (dry) {
    console.log(`\nTITLE: ${issue.title}\nEXCERPT: ${issue.excerpt}\n\n${markdown}`)
    return
  }

  // Art: c0mpute render until 05:58 Pacific (10 min on a manual run); procedural if the queue is too slow.
  // Back issues get procedural art now; src/art-backfill.ts upgrades them later.
  const slug = `ai-news-${day.ymd}`
  const toSend = msUntilPacific(5, 58)
  const artDeadline = backDay ? 0 : Date.now() + (toSend > 0 && !args.has('--now') ? toSend : 10 * 60_000)
  const art = await ensureArt(slug, issue.title, 'issue', artDeadline).catch((e) => {
    console.error(`[daily] art failed: ${e?.message ?? e}`)
    return null
  })
  if (art) console.log(`[daily] art: ${art}`)

  // Written early (the timer fires 05:00 so a slow peer node and the art still make it); send at 06:00 Pacific sharp.
  if (!args.has('--now') && !backDay) {
    const wait = msUntilPacific(6, 0)
    if (wait > 0 && wait < 75 * 60_000) {
      console.log(`[daily] holding the issue ${Math.round(wait / 1000)}s until 06:00 Pacific`)
      await Bun.sleep(wait)
    }
  }

  const base = process.env.BL0GGERS_BASE ?? 'https://ai.bl0ggers.com'
  const key = process.env.BL0GGERS_API_KEY
  if (!key) throw new Error('BL0GGERS_API_KEY is not set')
  const broadcast = !draft && !backDay
  const payload = JSON.stringify({
    external_id: `ai-daily:${day.ymd}`, // a re-run the same day updates the issue instead of duplicating it
    slug,
    image_url: art ? imageUrl(slug) : undefined,
    channel: 'newsletter',
    status: draft ? 'draft' : 'published',
    title: issue.title,
    excerpt: issue.excerpt || undefined,
    markdown,
    tags: ['ai', 'ai-news', 'daily'],
    broadcast,
  })
  let r: Response | null = null
  let body: any = {}
  for (let attempt = 1; attempt <= 5; attempt++) {
    r = await fetch(`${base}/api/v1/posts`, {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: payload,
      signal: AbortSignal.timeout(60_000),
    }).catch(() => null)
    body = r ? await r.json().catch(() => ({})) : {}
    if (r && r.status < 500) break
    console.error(`[daily] bl0ggers ${r?.status ?? 'unreachable'} (attempt ${attempt}); retrying in 60s`)
    await Bun.sleep(60_000)
  }
  if (!r?.ok || !body?.ok) throw new Error(`bl0ggers ${r?.status}: ${JSON.stringify(body).slice(0, 300)}`)
  console.log(
    `[daily] ${body.data?.created === false ? 'updated' : 'published'} ${body.data?.url ?? body.data?.slug} (${draft ? 'draft' : broadcast ? 'live, broadcast' : 'live, back issue, no email'})`,
  )
}

if (import.meta.main) {
  main().catch((e) => {
    console.error(`[daily] FAILED: ${e?.message ?? e}`)
    process.exit(1)
  })
}
