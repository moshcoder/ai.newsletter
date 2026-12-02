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

loadEnv()

const args = new Set(process.argv.slice(2))
const dry = args.has('--dry-run')
const draft = args.has('--draft')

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
  const day = pacificDay()
  const t0 = Date.now()
  const items = await gather(24)
  console.log(`[daily] ${day.ymd}: ${items.length} items gathered in ${((Date.now() - t0) / 1000).toFixed(1)}s`)

  const issue = await writeIssue(items, day.long)
  console.log(`[daily] written by ${issue.provider}/${issue.model}, ${issue.cited} sources, ${issue.markdown.length} chars`)

  const markdown = `*${day.long}* · What shipped in AI in the last 24 hours.

${issue.markdown}

---

Forwarded this? [Get AI News Daily every morning at 6am Pacific](${JOIN}). Read every issue at [ai.newsletter.pit.world](${SITE}) or [ai.bl0ggers.com](https://ai.bl0ggers.com/issues). Got a launch or a tip? [Send it in](https://ai.bl0ggers.com/submit).

*Written by AI on the [c0mpute](https://c0mpute.com) network from public sources gathered by [rssamplifier](https://rssamp.com) and [nichedb](https://nichedb.dev). Every item links to its source.*`

  if (dry) {
    console.log(`\nTITLE: ${issue.title}\nEXCERPT: ${issue.excerpt}\n\n${markdown}`)
    return
  }

  // Written early (the timer fires 05:45 so a slow peer node still makes it); send at 06:00 Pacific sharp.
  if (!args.has('--now')) {
    const wait = msUntilPacific(6, 0)
    if (wait > 0 && wait < 30 * 60_000) {
      console.log(`[daily] holding the issue ${Math.round(wait / 1000)}s until 06:00 Pacific`)
      await Bun.sleep(wait)
    }
  }

  const base = process.env.BL0GGERS_BASE ?? 'https://ai.bl0ggers.com'
  const key = process.env.BL0GGERS_API_KEY
  if (!key) throw new Error('BL0GGERS_API_KEY is not set')
  const r = await fetch(`${base}/api/v1/posts`, {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      external_id: `ai-daily:${day.ymd}`,
      slug: `ai-news-${day.ymd}`,
      channel: 'newsletter',
      status: draft ? 'draft' : 'published',
      title: issue.title,
      excerpt: issue.excerpt || undefined,
      markdown,
      tags: ['ai', 'ai-news', 'daily'],
      broadcast: !draft,
    }),
    signal: AbortSignal.timeout(60_000),
  })
  const body = await r.json().catch(() => ({}))
  if (!r.ok || !body?.ok) throw new Error(`bl0ggers ${r.status}: ${JSON.stringify(body).slice(0, 300)}`)
  console.log(`[daily] ${body.data?.created === false ? 'updated' : 'published'} ${body.data?.url ?? body.data?.slug} (${draft ? 'draft' : 'live, broadcast'})`)
}

if (import.meta.main) {
  main().catch((e) => {
    console.error(`[daily] FAILED: ${e?.message ?? e}`)
    process.exit(1)
  })
}
