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
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promoBlock } from '@profullstack/cross-promo'
import { gameEmailBody } from './games-daily.ts'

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

export type GameRoundEmail = { date: string; topic: string; questions: Array<{ prompt: string; options: string[] }> }

/** Normalize the two confirmed lists once, so nobody receives both daily sends. */
export function partitionRecipients(aiInput: Iterable<string>, gameInput: Iterable<string>) {
  const ai = new Set([...aiInput].map((email) => email.trim().toLowerCase()).filter(Boolean))
  const games = new Set([...gameInput].map((email) => email.trim().toLowerCase()).filter(Boolean))
  const aiOnly = [...ai].filter((email) => !games.has(email)).sort()
  const gameOnly = [...games].filter((email) => !ai.has(email)).sort()
  const both = [...ai].filter((email) => games.has(email)).sort()
  return { aiOnly, gameOnly, both }
}

/** Myna --json has returned object-wrapped arrays and bare arrays across releases. */
export function subscriberEmails(raw: string): string[] {
  let parsed: unknown
  try { parsed = JSON.parse(raw) } catch { return [] }
  const root = parsed as any
  const rows = Array.isArray(root) ? root : root?.subscribers ?? root?.contacts ?? root?.emails ?? root?.data ?? []
  if (!Array.isArray(rows)) return []
  const out = new Set<string>()
  for (const row of rows) {
    const email = typeof row === 'string' ? row : row?.email ?? row?.address
    const status = String(row?.status ?? '').toLowerCase()
    if (typeof email !== 'string' || row?.active === false || ['unsubscribed', 'opted-out', 'inactive', 'suppressed'].includes(status)) continue
    const clean = email.trim().toLowerCase()
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) out.add(clean)
  }
  return [...out]
}

export function pacificDate(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(now)
}

function sh(cmd: string[], input?: string): { code: number; out: string; err: string } {
  const p = Bun.spawnSync(cmd, { stdin: input === undefined ? 'ignore' : new TextEncoder().encode(input) })
  return { code: p.exitCode ?? 1, out: p.stdout.toString(), err: p.stderr.toString() }
}

/** Pull one secret into a private runtime file, return its value, then erase the file. */
function vaultValue(project: string, name: string): string | null {
  const base = process.env.XDG_RUNTIME_DIR ?? join(homedir(), '.local', 'share', 'ai-newsletter')
  mkdirSync(base, { recursive: true, mode: 0o700 })
  const dir = mkdtempSync(join(base, 'ai-vault-'))
  const file = join(dir, 'env')
  try {
    chmodSync(dir, 0o700)
    const result = sh(['logicsrc', 'teams', 'pull', 'profullstack', project, 'prod', '--env', file])
    if (result.code !== 0) return null
    const line = readFileSync(file, 'utf8').split('\n').find((item) => item.startsWith(`${name}=`))
    return line?.slice(name.length + 1).replace(/^['"]|['"]$/g, '') || null
  } catch { return null }
  finally {
    try { writeFileSync(file, '0'.repeat(256), { mode: 0o600 }) } catch {}
    rmSync(dir, { recursive: true, force: true })
  }
}

export async function fetchGameRound(date: string, fetchImpl: typeof fetch = fetch): Promise<GameRoundEmail | null> {
  if (date !== pacificDate()) return null
  const response = await fetchImpl(`https://pit.world/api/games/round?date=${encodeURIComponent(date)}`, { signal: AbortSignal.timeout(15_000) })
  if (response.status === 404) return null
  if (!response.ok) throw new Error(`pit.world daily round returned ${response.status}`)
  const value = await response.json() as GameRoundEmail
  if (value.date !== date || !value.topic || !Array.isArray(value.questions) || value.questions.length !== 10 || value.questions.some((q) => typeof q.prompt !== 'string' || !Array.isArray(q.options) || q.options.length !== 4))
    throw new Error('pit.world returned an invalid daily round')
  return value
}

async function fetchConfirmedGames(token: string): Promise<string[]> {
  const response = await fetch(`https://pit.world/api/admin/subscribers.json?site=games.pit.world`, {
    headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
    signal: AbortSignal.timeout(15_000),
  })
  if (!response.ok) throw new Error(`pit.world subscriber list returned ${response.status}`)
  const value = await response.json() as { subscribers?: Array<{ email?: string }> }
  return (value.subscribers ?? []).flatMap((row) => typeof row.email === 'string' ? [row.email] : [])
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
  return vaultValue('ai-profullstack-com', 'RESEND_API_KEY')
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

function buildCombinedBody(issue: Issue, round: GameRoundEmail, promoMarkdown: string): string {
  return [buildBody(issue, ''), '---', gameEmailBody(round, ''), promoMarkdown.trim()].filter(Boolean).join('\n\n') + '\n'
}

function importCohort(list: string, emails: string[]): void {
  if (!emails.length) return
  const base = process.env.XDG_RUNTIME_DIR ?? join(homedir(), '.local', 'share', 'ai-newsletter')
  mkdirSync(base, { recursive: true, mode: 0o700 })
  const dir = mkdtempSync(join(base, 'ai-cohort-'))
  const file = join(dir, 'subscribers.csv')
  try {
    chmodSync(dir, 0o700)
    writeFileSync(file, `email\n${emails.join('\n')}\n`, { mode: 0o600 })
    const imported = sh(['myna', 'newsletter', 'import', file, '--list', list])
    if (imported.code !== 0) throw new Error('myna could not import a daily email cohort')
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

function sendCohort(options: { id: string; list: string; subject: string; body: string; test?: string }): boolean {
  const status = issueStatus(options.id)
  if (status && status !== 'draft' && !options.test) return false
  const verb = status ? ['edit', options.id] : ['create', '--id', options.id]
  const made = sh([
    'myna', 'newsletter', ...verb, '--subject', options.subject, '--list', options.list, '--via', VIA,
    '--reply-to', REPLY_TO, '--cta-set', 'none', '--service', 'Profullstack',
  ], options.body)
  if (made.code !== 0) throw new Error(`myna newsletter ${verb[0]} failed`)
  const args = options.test
    ? ['myna', 'newsletter', 'send', options.id, '--to', options.test, '--via', VIA]
    : ['myna', 'newsletter', 'send', options.id, '--yes', '--max-per-day', '200', '--via', VIA]
  const sent = sh(args)
  if (sent.code !== 0) throw new Error(`myna newsletter send failed for ${options.id}`)
  return true
}

async function confirmedGameEmails(): Promise<string[]> {
  const token = process.env.PIT_ADMIN_TOKEN ?? vaultValue('pit-world', 'PIT_ADMIN_TOKEN')
  if (!token) {
    console.error('[pfs-send] Pit admin credential unavailable; daily games cohort skipped')
    return []
  }
  return fetchConfirmedGames(token)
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

  let round: GameRoundEmail | null = null
  try { round = await fetchGameRound(ymd) }
  catch (error) { console.error(`[pfs-send] daily round unavailable: ${error instanceof Error ? error.message : 'request failed'}`) }
  const promo = await promoBlock({ site: SITE, audience: 'developers' }).catch(() => null)
  const promoText = promo?.markdown ?? ''
  const body = round ? buildCombinedBody(issue, round, promoText) : buildBody(issue, promoText)
  const id = `ai-daily-${ymd}`
  const subject = round ? `${issue.title.slice(0, 70)} + a quick game` : issue.title
  if (dry) {
    console.log(`[pfs-send] ${id} -> daily cohorts\nSubject: ${subject}\n\n${body}`)
    return
  }

  if (test) {
    const testId = `${id}-test`
    sendCohort({ id: testId, list: LIST, subject, body, test })
    console.log(`[pfs-send] one test copy sent${round ? ' with the daily round' : ''}`)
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

  const aiResult = sh(['myna', 'newsletter', 'subscribers', '--list', LIST, '--json'])
  if (aiResult.code !== 0) throw new Error('myna could not read the active daily AI list')
  const aiEmails = subscriberEmails(aiResult.out)
  const gameEmails = round ? await confirmedGameEmails().catch((error) => {
    console.error(`[pfs-send] confirmed games list unavailable: ${error instanceof Error ? error.message : 'request failed'}`)
    return []
  }) : []
  const cohorts = partitionRecipients(aiEmails, gameEmails)
  const legacyStatus = issueStatus(id)
  const names = {
    aiOnly: `ai-daily-ai-${ymd}`,
    gameOnly: `ai-daily-games-${ymd}`,
    both: `ai-daily-both-${ymd}`,
  }
  importCohort(names.aiOnly, cohorts.aiOnly)
  importCohort(names.gameOnly, cohorts.gameOnly)
  importCohort(names.both, cohorts.both)
  // During rollout, the old ai-daily-<date> campaign may already have mailed
  // today's AI list. Respect that ledger: send only to opt-in game addresses
  // outside that list, and never send the old cohort a second message today.
  const alreadyMailedToday = Boolean(legacyStatus && legacyStatus !== 'draft')
  const sent = [
    !alreadyMailedToday && cohorts.aiOnly.length ? sendCohort({ id: `${id}-ai`, list: names.aiOnly, subject: issue.title, body: buildBody(issue, promoText) }) : false,
    round && cohorts.gameOnly.length ? sendCohort({ id: `${id}-games`, list: names.gameOnly, subject: `Today's quick round: ${round.topic}`, body: gameEmailBody(round, promoText) }) : false,
    !alreadyMailedToday && round && cohorts.both.length ? sendCohort({ id: `${id}-both`, list: names.both, subject, body }) : false,
  ].filter(Boolean).length
  console.log(`[pfs-send] ${id}: ${sent} cohort message(s); ${cohorts.aiOnly.length} AI-only, ${cohorts.gameOnly.length} games-only, ${cohorts.both.length} combined recipients${alreadyMailedToday ? '; existing AI issue suppressed repeat sends for today' : ''}. One Myna message per person; daily cap stays 200.`)
}

if (import.meta.main) {
  main().catch((e) => {
    console.error(`[pfs-send] FAILED: ${e?.message ?? e}`)
    process.exit(1)
  })
}
