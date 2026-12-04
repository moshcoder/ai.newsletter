/**
 * Mails the day's AI News Daily issue to every Profullstack user, through myna.
 *
 * Runs on dev2 (where myna, the profullstack user lists and the bl0ggers
 * database live) from ai-newsletter-myna.timer at 06:15 Pacific, after
 * daily.ts (vienna) has published the issue on ai.bl0ggers.com, which mails
 * the publication's own subscribers itself.
 *
 *   bun src/profullstack-send.ts                 today's issue (Pacific date) to the list
 *   bun src/profullstack-send.ts --test <addr>   one test copy, nothing sent to the list
 *   bun src/profullstack-send.ts --date 2026-12-04 --dry-run
 *
 * Unsubscribe: myna adds the footer link and RFC 8058 List-Unsubscribe +
 * List-Unsubscribe-Post headers to every message; an opt-out is global in
 * myna, so it holds for every later issue and every other list. Before each
 * send, addresses Resend reports as bounced or complained in the last two days
 * are opted out in myna too, so a dead address is mailed at most once.
 *
 * Idempotent: the myna issue id is ai-daily-<date>; once it exists and has
 * gone out, a re-run does nothing (myna's ledger also never mails anyone twice).
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { promoBlock } from '@profullstack/cross-promo'

export const PUBLICATION_ID = process.env.AI_PUBLICATION_ID ?? '3eb5ea7e-317d-4cd1-81b0-c60a97397cff'
export const SITE = 'ai.bl0ggers.com'
const LIST = process.env.AI_MYNA_LIST ?? 'profullstack-users-2026-12-04'
const DB = process.env.BL0GGERS_DB_CONTAINER ?? 'bl0ggers-com-supabase-db'
const REPLY_TO = process.env.AI_REPLY_TO ?? 'anthony@profullstack.com'
const VIA = process.env.AI_MYNA_VIA ?? 'resend'

export type Issue = {
  slug: string
  title: string
  excerpt: string | null
  markdown: string
  image_url: string | null
  published_at: string
}

export function pacificDate(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(now)
}

function sh(cmd: string[], input?: string): { code: number; out: string; err: string } {
  const p = Bun.spawnSync(cmd, { stdin: input === undefined ? 'ignore' : new TextEncoder().encode(input) })
  return { code: p.exitCode ?? 1, out: p.stdout.toString(), err: p.stderr.toString() }
}

/** The published issue for a Pacific date, read from the bl0ggers database (external_id ai-daily:<date>). */
export function fetchIssue(ymd: string): Issue | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) throw new Error(`bad date ${ymd}`)
  const sql = `select row_to_json(t) from (select slug, title, meta_description as excerpt, content_markdown as markdown,
    image_url, published_at from blog_posts where publication_id = '${PUBLICATION_ID}' and channel = 'newsletter'
    and status = 'published' and published_at <= now() and source_id = '${PUBLICATION_ID}:ai-daily:${ymd}') t`
  const r = sh(['docker', 'exec', '-i', DB, 'psql', '-U', 'postgres', '-d', 'postgres', '-At', '-v', 'ON_ERROR_STOP=1'], sql)
  if (r.code !== 0) throw new Error(`psql: ${r.err.trim()}`)
  const line = r.out.trim().split('\n').filter(Boolean)[0]
  return line ? (JSON.parse(line) as Issue) : null
}

/** The email body (markdown; myna wraps it in the branded layout and adds the unsubscribe footer). */
export function buildBody(issue: Issue, promoMarkdown: string): string {
  const url = `https://${SITE}/issues/${issue.slug}`
  const utm = 'utm_source=profullstack-users&utm_medium=email&utm_campaign=ai-daily'
  const parts = [
    issue.image_url ? `[![${issue.title.replace(/[[\]]/g, '')}](${issue.image_url})](${url}?${utm})` : '',
    issue.markdown.trim(),
    '---',
    `[Read this issue on the web](${url}?${utm}) · [Past issues](https://${SITE}/issues?${utm}) · [Get it on its own list](https://${SITE}/join?${utm})`,
    'You get AI News Daily because you have an account with a Profullstack product. One click on the unsubscribe link below stops it for good.',
    promoMarkdown.trim(),
  ]
  return `${parts.filter(Boolean).join('\n\n')}\n`
}

/** RESEND_API_KEY for the bounce sweep, read from the logicsrc vault at run time (never stored). */
function resendKey(): string | null {
  if (process.env.RESEND_SWEEP_KEY) return process.env.RESEND_SWEEP_KEY
  const dir = mkdtempSync(join(process.env.XDG_RUNTIME_DIR ?? tmpdir(), 'ai-myna-'))
  const file = join(dir, 'env')
  try {
    const r = sh(['logicsrc', 'teams', 'pull', 'profullstack', 'ai-profullstack-com', 'prod', '--env', file])
    if (r.code !== 0) return null
    const m = readFileSync(file, 'utf8').match(/^RESEND_API_KEY=["']?([^"'\n]+)/m)
    return m?.[1] ?? null
  } catch {
    return null
  } finally {
    try { writeFileSync(file, '0'.repeat(256)) } catch {}
    rmSync(dir, { recursive: true, force: true })
  }
}

/** Addresses Resend marked bounced or complained in the last `hours`. */
export async function recentBadAddresses(key: string, hours = 48, maxPages = 150): Promise<Set<string>> {
  const bad = new Set<string>()
  const cutoff = Date.now() - hours * 3600_000
  let after: string | undefined
  for (let page = 0; page < maxPages; page++) {
    const url = `https://api.resend.com/emails?limit=100${after ? `&after=${after}` : ''}`
    const r = await fetch(url, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(20_000) })
    if (r.status === 429) { await Bun.sleep(1500); page--; continue }
    if (!r.ok) break
    const body = (await r.json()) as { data?: { id: string; to: string[]; last_event?: string; created_at: string }[]; has_more?: boolean }
    const rows = body.data ?? []
    for (const row of rows) {
      if (row.last_event === 'bounced' || row.last_event === 'complained') for (const to of row.to) bad.add(to.toLowerCase())
    }
    const last = rows.at(-1)
    if (!last || !body.has_more || Date.parse(last.created_at) < cutoff) break
    after = last.id
    await Bun.sleep(120) // Resend allows 10 requests a second
  }
  return bad
}

function issueStatus(id: string): string | null {
  const r = sh(['myna', 'newsletter', 'show', id])
  if (r.code !== 0) return null
  return r.out.split('\n')[0]?.trim().split(/\s+/)[1] ?? 'unknown'
}

async function main() {
  const args = process.argv.slice(2)
  const flag = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined }
  const ymd = flag('--date') ?? pacificDate()
  const test = flag('--test')
  const dry = args.includes('--dry-run')

  // daily.ts holds the issue until 06:00 Pacific; give a slow morning up to 50 minutes.
  let issue = fetchIssue(ymd)
  for (let i = 0; !issue && !test && !dry && i < 10; i++) {
    console.log(`[pfs-send] no published issue for ${ymd} yet; waiting 5 min`)
    await Bun.sleep(5 * 60_000)
    issue = fetchIssue(ymd)
  }
  if (!issue) throw new Error(`no published issue for ${ymd}`)

  const promo = await promoBlock({ site: SITE, audience: 'developers' }).catch(() => null)
  const body = buildBody(issue, promo?.markdown ?? '')
  const id = `ai-daily-${ymd}${test ? '-test' : ''}`
  const subject = issue.title
  if (dry) {
    console.log(`[pfs-send] ${id} -> ${LIST}\nSubject: ${subject}\n\n${body}`)
    return
  }

  const status = issueStatus(id)
  if (status && status !== 'draft' && !test) {
    console.log(`[pfs-send] ${id} is already ${status}; nothing to do`)
    return
  }

  const verb = status ? ['edit', id] : ['create', '--id', id]
  const made = sh(
    ['myna', 'newsletter', ...verb, '--subject', subject, '--list', LIST, '--via', VIA, '--reply-to', REPLY_TO,
      '--cta-set', 'none', '--service', 'Profullstack'],
    body,
  )
  if (made.code !== 0) throw new Error(`myna newsletter ${verb[0]}: ${made.err.trim() || made.out.trim()}`)

  if (test) {
    const r = sh(['myna', 'newsletter', 'send', id, '--to', test, '--via', VIA])
    console.log(r.out.trim() || r.err.trim())
    if (r.code !== 0) throw new Error('test send failed')
    return
  }

  const key = resendKey()
  if (key) {
    const bad = await recentBadAddresses(key).catch((e) => { console.error(`[pfs-send] bounce sweep failed: ${e?.message ?? e}`); return new Set<string>() })
    for (const email of bad) sh(['myna', 'newsletter', 'unsubscribe', email])
    console.log(`[pfs-send] bounce sweep: ${bad.size} bounced/complained addresses opted out`)
  } else {
    console.error('[pfs-send] no Resend key; bounce sweep skipped (Resend still suppresses hard bounces itself)')
  }

  // Pull the latest one-click unsubscribes from myna cloud so nobody who clicked yesterday gets today's.
  const synced = sh(['myna', 'newsletter', 'sync-optouts'])
  console.log(`[pfs-send] ${synced.out.trim().split('\n')[0] ?? ''}`)

  const r = sh(['myna', 'newsletter', 'send', id, '--yes', '--background', '--via', VIA])
  console.log(r.out.trim() || r.err.trim())
  if (r.code !== 0) throw new Error('list send failed to start')
  console.log(`[pfs-send] ${id} sending to ${LIST}`)
}

if (import.meta.main) {
  main().catch((e) => {
    console.error(`[pfs-send] FAILED: ${e?.message ?? e}`)
    process.exit(1)
  })
}
