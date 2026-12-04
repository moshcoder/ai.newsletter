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
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { promoBlock } from '@profullstack/cross-promo'
import { buildEmailLayouts, type Tracking } from './newsletter-email.ts'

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
  trending?: Array<{ title: string; url: string }>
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
    image_url, published_at, (select coalesce(json_agg(json_build_object('title', recent.title, 'url', 'https://ai.bl0ggers.com/issues/' || recent.slug)), '[]'::json)
      from (select title, slug from blog_posts where publication_id = '${PUBLICATION_ID}' and channel = 'newsletter'
        and status = 'published' and published_at < p.published_at order by published_at desc limit 3) recent) as trending
    from blog_posts p where publication_id = '${PUBLICATION_ID}' and channel = 'newsletter'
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

/** Read one existing production secret from the logicsrc vault without persisting it. */
function vaultValue(name: string): string | null {
  const dir = mkdtempSync(join(process.env.XDG_RUNTIME_DIR ?? homedir(), 'ai-newsletter-vault-'))
  chmodSync(dir, 0o700)
  const file = join(dir, 'env')
  try {
    const r = sh(['logicsrc', 'teams', 'pull', 'profullstack', 'ai-profullstack-com', 'prod', '--env', file])
    if (r.code !== 0) return null
    chmodSync(file, 0o600)
    const m = readFileSync(file, 'utf8').match(new RegExp(`^${name}=["']?([^"'\\n]+)`, 'm'))
    return m?.[1] ?? null
  } catch {
    return null
  } finally {
    try { writeFileSync(file, '0'.repeat(256)) } catch {}
    rmSync(dir, { recursive: true, force: true })
  }
}

/** RESEND_API_KEY for the bounce sweep, read from the logicsrc vault at run time (never stored). */
function resendKey(): string | null {
  return process.env.RESEND_SWEEP_KEY ?? process.env.RESEND_API_KEY ?? vaultValue('RESEND_API_KEY')
}

function bl0ggersKey(): string | null {
  return process.env.BL0GGERS_API_KEY ?? vaultValue('BL0GGERS_API_KEY')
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

function issueLinks(issue: Issue, promoMarkdown = ''): string[] {
  const web = `https://${SITE}/issues/${issue.slug}?utm_source=profullstack-users&utm_medium=email&utm_campaign=ai-daily`
  const links = [web, `https://${SITE}/issues/${issue.slug}`, `https://${SITE}/issues?utm_source=profullstack-users&utm_medium=email&utm_campaign=ai-daily`, `https://${SITE}/join?utm_source=profullstack-users&utm_medium=email&utm_campaign=ai-daily`]
  for (const match of issue.markdown.matchAll(/\]\((https?:[^)\s]+)\)/g)) links.push(match[1]!)
  for (const item of issue.trending ?? []) links.push(item.url)
  for (const match of promoMarkdown.matchAll(/\]\((https?:[^)\s]+)\)/g)) links.push(match[1]!)
  return [...new Set(links.filter((url) => { try { return new URL(url).protocol === 'https:' } catch { return false } }))].slice(0, 150)
}

async function registerExperiment(issue: Issue, ymd: string, promoMarkdown = ''): Promise<Tracking> {
  const key = bl0ggersKey()
  if (!key) throw new Error('BL0GGERS_API_KEY is not set; refusing to send an untracked split.')
  const base = (process.env.BL0GGERS_BASE ?? 'https://ai.bl0ggers.com').replace(/\/$/, '')
  const variants = [
    { key: 'A', template_id: 'editorial', name: 'Editorial Notes' },
    { key: 'B', template_id: 'split', name: 'Signal Split' },
    { key: 'C', template_id: 'midnight', name: 'Midnight Brief' },
  ]
  const response = await fetch(`${base}/api/v1/email-experiments`, {
    method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ external_id: `ai-daily:${ymd}`, slug: issue.slug, title: issue.title, variants, links: issueLinks(issue, promoMarkdown) }),
    signal: AbortSignal.timeout(30_000),
  })
  const body = await response.json().catch(() => ({})) as { ok?: boolean; data?: { id?: string; link_map?: Record<string, string>; tracking_origin?: string }; error?: string }
  if (!response.ok || !body.ok || !body.data?.id || !body.data.link_map || !body.data.tracking_origin)
    throw new Error(`bl0ggers experiment setup failed (${response.status}): ${body.error ?? 'invalid response'}`)
  return { experimentId: body.data.id, linkMap: body.data.link_map, origin: body.data.tracking_origin }
}

function writeLayoutsFile(layouts: ReturnType<typeof buildEmailLayouts>): { dir: string; file: string } {
  const dir = mkdtempSync(join(process.env.XDG_RUNTIME_DIR ?? homedir(), 'ai-newsletter-email-'))
  chmodSync(dir, 0o700)
  const file = join(dir, 'variants.json')
  writeFileSync(file, JSON.stringify(layouts), { mode: 0o600 })
  return { dir, file }
}

async function syncExperiment(ymd: string): Promise<void> {
  const key = bl0ggersKey()
  if (!key) return
  const id = `ai-daily-${ymd}`
  const show = sh(['myna', 'newsletter', 'show', id, '--json'])
  if (show.code !== 0) return
  let newsletter: { deliveries?: Array<{ state: string; msgId?: string; variant?: string; at?: string }> }
  try { newsletter = JSON.parse(show.out) } catch { return }
  const deliveries = (newsletter.deliveries ?? []).filter((delivery) => delivery.state === 'sent' && delivery.msgId && delivery.variant)
    .map((delivery) => ({ message_id: delivery.msgId!, variant: delivery.variant!, sent_at: delivery.at ?? new Date().toISOString() }))
  if (!deliveries.length) return
  const base = (process.env.BL0GGERS_BASE ?? 'https://ai.bl0ggers.com').replace(/\/$/, '')
  const lookup = await fetch(`${base}/api/v1/email-experiments?external_id=${encodeURIComponent(`ai-daily:${ymd}`)}`, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(20_000) })
  const found = await lookup.json().catch(() => ({})) as { data?: { id?: string } }
  if (!lookup.ok || !found.data?.id) return
  const response = await fetch(`${base}/api/v1/email-experiments/${found.data.id}/deliveries`, {
    method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ deliveries }), signal: AbortSignal.timeout(30_000),
  })
  if (!response.ok) console.error(`[pfs-send] delivery stats sync failed for ${ymd}: HTTP ${response.status}`)
}

function yesterday(ymd: string): string {
  const day = new Date(`${ymd}T12:00:00Z`)
  day.setUTCDate(day.getUTCDate() - 1)
  return day.toISOString().slice(0, 10)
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

  if (!test) {
    await syncExperiment(ymd)
    await syncExperiment(yesterday(ymd))
  }

  const status = issueStatus(id)
  if (status && status !== 'draft' && !test) {
    console.log(`[pfs-send] ${id} is already ${status}; nothing to do`)
    return
  }

  const tracking = test ? undefined : await registerExperiment(issue, ymd, promo?.markdown ?? '')
  const layouts = buildEmailLayouts(issue, tracking, promo?.markdown ?? '')
  const temp = writeLayoutsFile(layouts)
  try {
    const verb = status ? ['edit', id] : ['create', '--id', id]
    const made = sh(
      ['myna', 'newsletter', ...verb, '--subject', subject, '--list', LIST, '--via', VIA, '--reply-to', REPLY_TO,
        '--cta-set', 'none', '--email-variants', temp.file, '--service', 'Profullstack'],
      body,
    )
    if (made.code !== 0) throw new Error(`myna newsletter ${verb[0]}: ${made.err.trim() || made.out.trim()}`)

    if (test) {
      for (const [index, layout] of layouts.entries()) {
        const variant = String.fromCharCode(65 + index)
        const r = sh(['myna', 'newsletter', 'send', id, '--to', test, '--variant', variant, '--via', VIA])
        console.log(`${layout.name}: ${r.out.trim() || r.err.trim()}`)
        if (r.code !== 0) throw new Error(`test send failed for variant ${variant}`)
      }
      return
    }
  } finally {
    rmSync(temp.dir, { recursive: true, force: true })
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
