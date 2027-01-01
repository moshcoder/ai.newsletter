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
import { buildEmailLayouts, type Layout, type Tracking } from './newsletter-email.ts'
import { gameEmailBody } from './games-daily.ts'
import { builtMarkdown, fetchBuilt, type BuiltItem } from './built.ts'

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
  /** When the issue before this one went out: the start of "what we built since the last issue". */
  previous_published_at?: string | null
  built?: BuiltItem[]
}

export type GameRoundEmail = { date: string; topic: string; questions: Array<{ prompt: string; options: string[] }> }

/** Normalize the confirmed lists once so nobody receives both daily messages. */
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

/** The published issue for a Pacific date, read from the bl0ggers database (external_id ai-daily:<date>). */
export function fetchIssue(ymd: string): Issue | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) throw new Error(`bad date ${ymd}`)
  const sql = `select row_to_json(t) from (select slug, title, meta_description as excerpt, content_markdown as markdown,
    image_url, published_at, (select coalesce(json_agg(json_build_object('title', recent.title, 'url', 'https://ai.bl0ggers.com/issues/' || recent.slug)), '[]'::json)
      from (select title, slug from blog_posts where publication_id = '${PUBLICATION_ID}' and channel = 'newsletter'
        and status = 'published' and published_at < p.published_at order by published_at desc limit 3) recent) as trending,
    (select max(prev.published_at) from blog_posts prev where prev.publication_id = '${PUBLICATION_ID}' and prev.channel = 'newsletter'
        and prev.status = 'published' and prev.published_at < p.published_at) as previous_published_at
    from blog_posts p where publication_id = '${PUBLICATION_ID}' and channel = 'newsletter'
    and status = 'published' and published_at <= now() and source_id = '${PUBLICATION_ID}:ai-daily:${ymd}') t`
  const r = sh(['docker', 'exec', '-i', DB, 'psql', '-U', 'postgres', '-d', 'postgres', '-At', '-v', 'ON_ERROR_STOP=1'], sql)
  if (r.code !== 0) throw new Error(`psql: ${r.err.trim()}`)
  const line = r.out.trim().split('\n').filter(Boolean)[0]
  return line ? (JSON.parse(line) as Issue) : null
}

/** "Sponsor us ($9)": a one-time sponsorship through bl0ggers' CoinPay checkout (bl0ggers #112). */
export const SPONSOR_URL = process.env.AI_SPONSOR_URL ?? 'https://bl0ggers.com/sponsor/ai?utm_source=newsletter&utm_medium=email&utm_campaign=sponsor'

/** Named sponsors paid in the last 30 days (bl0ggers `sponsorships`), newest first. Never throws. */
export function fetchSponsors(): string[] {
  const sql = `select coalesce(json_agg(sponsor_name order by paid_at desc), '[]'::json) from (select sponsor_name, paid_at from sponsorships
    where publication_id = '${PUBLICATION_ID}' and show_name and sponsor_name is not null and paid_at > now() - interval '30 days'
    order by paid_at desc limit 5) s`
  try {
    const r = sh(['docker', 'exec', '-i', DB, 'psql', '-U', 'postgres', '-d', 'postgres', '-At', '-v', 'ON_ERROR_STOP=1'], sql)
    if (r.code !== 0) return []
    const names = JSON.parse(r.out.trim().split('\n')[0] || '[]')
    return Array.isArray(names) ? names.filter((n): n is string => typeof n === 'string' && n.trim().length > 0) : []
  } catch {
    return []
  }
}

export function sponsorMarkdown(sponsors: string[]): string {
  const clean = sponsors.map((n) => n.replace(/[[\]()*_`<>#]/g, '').trim()).filter(Boolean)
  const thanks = clean.length ? `Thanks to our sponsors: ${clean.join(', ')}.\n` : ''
  return `${thanks}Enjoy AI News Daily? [Sponsor us ($9)](${SPONSOR_URL}), a one-time $9 to keep it coming.`
}

/** The email body (markdown; myna wraps it in the branded layout and adds the unsubscribe footer). */
export function buildBody(issue: Issue, promoMarkdown: string): string {
  const url = `https://${SITE}/issues/${issue.slug}`
  const utm = 'utm_source=profullstack-users&utm_medium=email&utm_campaign=ai-daily'
  const parts = [
    issue.image_url ? `[![${issue.title.replace(/[[\]]/g, '')}](${issue.image_url})](${url}?${utm})` : '',
    issue.markdown.trim(),
    builtMarkdown(issue.built ?? []),
    '---',
    `[Read this issue on the web](${url}?${utm}) · [Past issues](https://${SITE}/issues?${utm}) · [Get it on its own list](https://${SITE}/join?${utm})`,
    'You get AI News Daily because you have an account with a Profullstack product. One click on the unsubscribe link below stops it for good.',
    promoMarkdown.trim(),
  ]
  return `${parts.filter(Boolean).join('\n\n')}\n`
}

function buildCombinedBody(issue: Issue, round: GameRoundEmail, promoMarkdown: string): string {
  return [buildBody(issue, ''), '---', gameEmailBody(round, ''), promoMarkdown.trim()].filter(Boolean).join('\n\n') + '\n'
}

/** Read one existing production secret from the logicsrc vault without persisting it. */
function vaultValue(name: string, project = 'ai-profullstack-com'): string | null {
  const base = process.env.XDG_RUNTIME_DIR ?? join(homedir(), '.local', 'share', 'ai-newsletter')
  mkdirSync(base, { recursive: true, mode: 0o700 })
  const dir = mkdtempSync(join(base, 'ai-newsletter-vault-'))
  chmodSync(dir, 0o700)
  const file = join(dir, 'env')
  try {
    const r = sh(['logicsrc', 'teams', 'pull', 'profullstack', project, 'prod', '--env', file])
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

async function confirmedGameEmails(): Promise<string[]> {
  const token = process.env.PIT_ADMIN_TOKEN ?? vaultValue('PIT_ADMIN_TOKEN', 'pit-world')
  if (!token) {
    console.error('[pfs-send] Pit admin credential unavailable; daily games cohort skipped')
    return []
  }
  return fetchConfirmedGames(token)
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
  for (const item of issue.built ?? []) links.push(item.url)
  for (const match of promoMarkdown.matchAll(/\]\((https?:[^)\s]+)\)/g)) links.push(match[1]!)
  return [...new Set(links.filter((url) => { try { return new URL(url).protocol === 'https:' } catch { return false } }))].slice(0, 150)
}

const EMAIL_VARIANTS: Array<{ template_id: Layout['id']; name: string }> = [
  { template_id: 'editorial', name: 'Editorial Notes' },
  { template_id: 'split', name: 'Signal Split' },
  { template_id: 'midnight', name: 'Midnight Brief' },
]

/**
 * The tracking origin bl0ggers hands back goes into every link of the email.
 * On 2026-12-18 it came back as http://0.0.0.0:8080 (the container bind) and
 * every link in the issue was dead. Only accept a public https origin;
 * otherwise use the bl0ggers base we called, which serves the same routes.
 */
export function safeTrackingOrigin(reported: string | undefined, base: string): string {
  try {
    const url = new URL(reported ?? '')
    const host = url.hostname.replace(/^\[|\]$/g, '')
    const internal = /^(0\.0\.0\.0|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|::1?|localhost)$/i.test(host)
    if (url.protocol === 'https:' && !internal) return url.origin
  } catch {
    // fall through
  }
  return new URL(base).origin
}

export function selectEmailLayouts(layouts: Layout[], selectedTemplateId: string | null | undefined): Layout[] {
  const selected = layouts.find((layout) => layout.id === selectedTemplateId)
  return selected ? [selected] : layouts
}

async function registerExperiment(issue: Issue, ymd: string, promoMarkdown = ''): Promise<{ tracking: Tracking; selectedTemplateId: string | null }> {
  const key = bl0ggersKey()
  if (!key) throw new Error('BL0GGERS_API_KEY is not set; refusing to send an untracked split.')
  const base = (process.env.BL0GGERS_BASE ?? 'https://ai.bl0ggers.com').replace(/\/$/, '')
  const selectedResponse = await fetch(`${base}/api/v1/email-experiments?selected_template=1`, {
    headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(20_000),
  })
  const selectedBody = await selectedResponse.json().catch(() => ({})) as { ok?: boolean; data?: { selected_template_id?: string | null }; error?: string }
  if (!selectedResponse.ok || !selectedBody.ok)
    throw new Error(`bl0ggers selected email template lookup failed (${selectedResponse.status}): ${selectedBody.error ?? 'invalid response'}`)
  const selectedVariant = EMAIL_VARIANTS.find((variant) => variant.template_id === selectedBody.data?.selected_template_id)
  const candidateVariants = selectedVariant ? [selectedVariant] : EMAIL_VARIANTS
  const variants = candidateVariants.map((variant, index) => ({ key: String.fromCharCode(65 + index), ...variant }))
  const selectedTemplateId = selectedVariant?.template_id ?? null
  const response = await fetch(`${base}/api/v1/email-experiments`, {
    method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ external_id: `ai-daily:${ymd}`, slug: issue.slug, title: issue.title, variants, links: issueLinks(issue, promoMarkdown) }),
    signal: AbortSignal.timeout(30_000),
  })
  const body = await response.json().catch(() => ({})) as { ok?: boolean; data?: { id?: string; link_map?: Record<string, string>; tracking_origin?: string }; error?: string }
  if (!response.ok || !body.ok || !body.data?.id || !body.data.link_map || !body.data.tracking_origin)
    throw new Error(`bl0ggers experiment setup failed (${response.status}): ${body.error ?? 'invalid response'}`)
  return {
    tracking: { experimentId: body.data.id, linkMap: body.data.link_map, origin: safeTrackingOrigin(body.data.tracking_origin, base) },
    selectedTemplateId,
  }
}

function writeLayoutsFile(layouts: ReturnType<typeof buildEmailLayouts>): { dir: string; file: string } {
  const dir = mkdtempSync(join(process.env.XDG_RUNTIME_DIR ?? homedir(), 'ai-newsletter-email-'))
  chmodSync(dir, 0o700)
  const file = join(dir, 'variants.json')
  writeFileSync(file, JSON.stringify(layouts), { mode: 0o600 })
  return { dir, file }
}

function importCohort(list: string, emails: string[]): void {
  if (!emails.length) return
  const base = process.env.XDG_RUNTIME_DIR ?? join(homedir(), '.local', 'share', 'ai-newsletter')
  mkdirSync(base, { recursive: true, mode: 0o700 })
  const dir = mkdtempSync(join(base, 'ai-newsletter-cohort-'))
  const file = join(dir, 'subscribers.csv')
  try {
    chmodSync(dir, 0o700)
    writeFileSync(file, `email\n${emails.join('\n')}\n`, { mode: 0o600 })
    const imported = sh(['myna', 'newsletter', 'import', file, '--list', list])
    if (imported.code !== 0) throw new Error('myna could not import a daily email cohort')
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

function sendCohort(options: { id: string; list: string; subject: string; body: string; layouts?: ReturnType<typeof buildEmailLayouts> }): boolean {
  const status = issueStatus(options.id)
  if (status && status !== 'draft') return false
  const layouts = options.layouts ? writeLayoutsFile(options.layouts) : null
  try {
    const verb = status ? ['edit', options.id] : ['create', '--id', options.id]
    const made = sh([
      'myna', 'newsletter', ...verb, '--subject', options.subject, '--list', options.list, '--via', VIA,
      '--reply-to', REPLY_TO, '--cta-set', 'none', ...(layouts ? ['--email-variants', layouts.file] : []), '--service', 'Profullstack',
    ], options.body)
    if (made.code !== 0) throw new Error(`myna newsletter ${verb[0]} failed`)
    const sent = sh(['myna', 'newsletter', 'send', options.id, '--yes', '--max-per-day', '200', '--via', VIA])
    if (sent.code !== 0) throw new Error(`myna newsletter send failed for ${options.id}`)
    return true
  } finally {
    if (layouts) rmSync(layouts.dir, { recursive: true, force: true })
  }
}

type MynaDelivery = { state: string; msgId?: string; variant?: string; at?: string }
export type DeliveryReport = { message_id: string; variant: string; sent_at: string }

/** Sent, tracked messages from `myna newsletter show --json`, whose deliveries are an object keyed by address. */
export function sentDeliveries(deliveries: Record<string, MynaDelivery> | MynaDelivery[] | null | undefined): DeliveryReport[] {
  return Object.values(deliveries ?? {})
    .filter((d) => d.state === 'sent' && d.msgId && d.variant)
    .map((d) => ({ message_id: d.msgId!, variant: d.variant!, sent_at: new Date(d.at ?? Date.now()).toISOString() }))
}

/** bl0ggers accepts at most 2,000 deliveries in one call. */
export function chunk<T>(rows: T[], size = 2000): T[][] {
  return Array.from({ length: Math.ceil(rows.length / size) }, (_, i) => rows.slice(i * size, (i + 1) * size))
}

/** The issue days to report: issues do not go out daily, and one send can take days to finish. */
export function recentDays(ymd: string, count = 14): string[] {
  return Array.from({ length: count }, (_, i) => {
    const day = new Date(`${ymd}T12:00:00Z`)
    day.setUTCDate(day.getUTCDate() - i)
    return day.toISOString().slice(0, 10)
  })
}

/** Reports what myna has sent to bl0ggers, which counts each message once however often it is reported. */
async function syncExperiment(ymd: string): Promise<void> {
  const key = bl0ggersKey()
  if (!key) return
  const show = sh(['myna', 'newsletter', 'show', `ai-daily-${ymd}`, '--json'])
  if (show.code !== 0) return
  const deliveries = sentDeliveries(JSON.parse(show.out).deliveries)
  if (!deliveries.length) return
  const base = (process.env.BL0GGERS_BASE ?? 'https://ai.bl0ggers.com').replace(/\/$/, '')
  const lookup = await fetch(`${base}/api/v1/email-experiments?external_id=${encodeURIComponent(`ai-daily:${ymd}`)}`, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(20_000) })
  const found = await lookup.json().catch(() => ({})) as { data?: { id?: string } }
  if (!lookup.ok || !found.data?.id) return
  for (const batch of chunk(deliveries)) {
    const response = await fetch(`${base}/api/v1/email-experiments/${found.data.id}/deliveries`, {
      method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ deliveries: batch }), signal: AbortSignal.timeout(60_000),
    })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
  }
  console.log(`[pfs-send] ${ymd}: ${deliveries.length} deliveries reported`)
}

/** Stats never stop a send: a day that fails is logged and tried again on the next run. */
async function syncRecent(ymd: string): Promise<void> {
  for (const day of recentDays(ymd)) {
    try { await syncExperiment(day) }
    catch (error) { console.error(`[pfs-send] delivery stats sync failed for ${day}: ${error instanceof Error ? error.message : error}`) }
  }
}

async function main() {
  const args = process.argv.slice(2)
  const flag = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined }
  const ymd = flag('--date') ?? pacificDate()
  const test = flag('--test')
  const dry = args.includes('--dry-run')
  if (args.includes('--sync-only')) return syncRecent(ymd)

  // daily.ts holds the issue until 06:00 Pacific; give a slow morning up to 50 minutes.
  let issue = fetchIssue(ymd)
  for (let i = 0; !issue && !test && !dry && i < 10; i++) {
    console.log(`[pfs-send] no published issue for ${ymd} yet; waiting 5 min`)
    await Bun.sleep(5 * 60_000)
    issue = fetchIssue(ymd)
  }
  if (!issue) throw new Error(`no published issue for ${ymd}`)
  issue.built = await builtSince(issue)

  const promoText = [
    sponsorMarkdown(fetchSponsors()),
    (await promoBlock({ site: SITE, audience: 'developers', rotate: ymd, limit: 5 }).catch(() => null))?.markdown ?? '',
  ].filter(Boolean).join('\n\n')
  let round: GameRoundEmail | null = null
  if (!test) {
    try { round = await fetchGameRound(ymd) }
    catch (error) { console.error(`[pfs-send] daily round unavailable: ${error instanceof Error ? error.message : 'request failed'}`) }
  }
  const id = `ai-daily-${ymd}${test ? '-test' : ''}`
  const body = buildBody(issue, promoText)
  const subject = issue.title
  if (dry) {
    console.log(`[pfs-send] ${id} -> daily Myna cohorts\nSubject: ${round ? `${subject} + a quick game` : subject}\n\n${round ? buildCombinedBody(issue, round, promoText) : body}`)
    return
  }

  if (test) {
    const layouts = buildEmailLayouts(issue, undefined, promoText)
    const temp = writeLayoutsFile(layouts)
    try {
      const status = issueStatus(id)
      const verb = status ? ['edit', id] : ['create', '--id', id]
      const made = sh(
        ['myna', 'newsletter', ...verb, '--subject', subject, '--list', LIST, '--via', VIA, '--reply-to', REPLY_TO,
          '--cta-set', 'none', '--email-variants', temp.file, '--service', 'Profullstack'],
        body,
      )
      if (made.code !== 0) throw new Error(`myna newsletter ${verb[0]}: ${made.err.trim() || made.out.trim()}`)
      for (const [index, layout] of layouts.entries()) {
        const variant = String.fromCharCode(65 + index)
        const result = sh(['myna', 'newsletter', 'send', id, '--to', test, '--variant', variant, '--via', VIA])
        console.log(`${layout.name}: ${result.out.trim() || result.err.trim()}`)
        if (result.code !== 0) throw new Error(`test send failed for variant ${variant}`)
      }
      return
    } finally {
      rmSync(temp.dir, { recursive: true, force: true })
    }
  }

  await syncRecent(ymd)

  const key = resendKey()
  if (key) {
    const bad = await recentBadAddresses(key).catch((e) => { console.error(`[pfs-send] bounce sweep failed: ${e?.message ?? e}`); return new Set<string>() })
    for (const email of bad) sh(['myna', 'newsletter', 'unsubscribe', email])
    console.log(`[pfs-send] bounce sweep: ${bad.size} bounced/complained addresses opted out`)
  } else {
    console.error('[pfs-send] no Resend key; bounce sweep skipped (Resend still suppresses hard bounces itself)')
  }

  // Pull one-click opt-outs before importing this day's lists and before every cohort send.
  const synced = sh(['myna', 'newsletter', 'sync-optouts'])
  if (synced.code !== 0) throw new Error('myna could not sync global opt-outs; no daily email was sent')
  console.log(`[pfs-send] ${synced.out.trim().split('\n')[0] ?? ''}`)

  const aiResult = sh(['myna', 'newsletter', 'subscribers', '--list', LIST, '--json'])
  if (aiResult.code !== 0) throw new Error('myna could not read the active daily AI list')
  const aiEmails = subscriberEmails(aiResult.out)
  const gameEmails = round ? await confirmedGameEmails().catch((error) => {
    console.error(`[pfs-send] confirmed games list unavailable: ${error instanceof Error ? error.message : 'request failed'}`)
    return []
  }) : []
  const cohorts = partitionRecipients(aiEmails, gameEmails)
  const lists = {
    ai: `ai-daily-ai-${ymd}`,
    games: `ai-daily-games-${ymd}`,
    both: `ai-daily-both-${ymd}`,
  }
  importCohort(lists.ai, cohorts.aiOnly)
  importCohort(lists.games, cohorts.gameOnly)
  importCohort(lists.both, cohorts.both)

  // On rollout day an earlier issue may already have reached the AI list. Do
  // not send any second message to those addresses; games-only opt-ins remain safe.
  const legacyStatus = issueStatus(id)
  const alreadyMailedToday = Boolean(legacyStatus && legacyStatus !== 'draft')
  const { sent, failures } = await runCohortSends([
    {
      name: 'AI-only',
      enabled: !alreadyMailedToday && cohorts.aiOnly.length > 0,
      send: async () => {
        const experiment = await registerExperiment(issue, ymd, promoText)
        const layouts = selectEmailLayouts(buildEmailLayouts(issue, experiment.tracking, promoText), experiment.selectedTemplateId)
        return sendCohort({ id, list: lists.ai, subject, body, layouts })
      },
    },
    {
      name: 'games-only',
      enabled: Boolean(round) && cohorts.gameOnly.length > 0,
      send: async () => sendCohort({
        id: `${id}-games`, list: lists.games, subject: `Today's quick round: ${round!.topic}`, body: gameEmailBody(round!, promoText),
      }),
    },
    {
      name: 'combined',
      enabled: !alreadyMailedToday && Boolean(round) && cohorts.both.length > 0,
      send: async () => sendCohort({
        id: `${id}-both`, list: lists.both, subject: `${subject} + a quick game`, body: buildCombinedBody(issue, round!, promoText),
      }),
    },
  ])
  console.log(`[pfs-send] ${id}: ${sent} cohort message(s); ${cohorts.aiOnly.length} AI-only, ${cohorts.gameOnly.length} games-only, ${cohorts.both.length} combined recipients${alreadyMailedToday ? '; existing AI issue suppressed repeat sends for today' : ''}. One Myna message per address.`)
  if (failures.length) throw new Error(`${failures.length} cohort(s) failed: ${failures.join('; ')}`)
}

/**
 * Merged public PRs between the previous issue and this one. A GitHub outage
 * must never hold the email: on any failure the section is left out.
 */
export async function builtSince(issue: Issue, fetchImpl: typeof fetch = fetch): Promise<BuiltItem[]> {
  if (process.env.AI_BUILT === '0') return []
  const end = Date.parse(issue.published_at)
  const fallback = new Date((Number.isNaN(end) ? Date.now() : end) - 24 * 3600_000).toISOString()
  const prev = issue.previous_published_at && !Number.isNaN(Date.parse(issue.previous_published_at)) ? issue.previous_published_at : fallback
  // Never reach back more than a week, even after a gap in issues.
  const floor = new Date((Number.isNaN(end) ? Date.now() : end) - 7 * 24 * 3600_000).toISOString()
  const since = Date.parse(prev) < Date.parse(floor) ? floor : prev
  try {
    const items = await fetchBuilt(since, fetchImpl)
    console.log(`[pfs-send] built since ${since}: ${items.length} item(s)`)
    return items
  } catch (error) {
    console.error(`[pfs-send] built section skipped: ${error instanceof Error ? error.message : String(error)}`)
    return []
  }
}

export type CohortSend = { name: string; enabled: boolean; send: () => Promise<boolean> }

/**
 * Send each cohort independently: a failure in one (for example the AI split
 * missing its bl0ggers tracking key) must never stop the games email from going
 * out. Failures are collected and reported once every cohort has been tried.
 */
export async function runCohortSends(cohorts: CohortSend[]): Promise<{ sent: number; failures: string[] }> {
  let sent = 0
  const failures: string[] = []
  for (const cohort of cohorts) {
    if (!cohort.enabled) continue
    try {
      if (await cohort.send()) sent++
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      console.error(`[pfs-send] ${cohort.name} cohort failed: ${message}`)
      failures.push(`${cohort.name}: ${message}`)
    }
  }
  return { sent, failures }
}

if (import.meta.main) {
  main().catch((e) => {
    console.error(`[pfs-send] FAILED: ${e?.message ?? e}`)
    process.exit(1)
  })
}
