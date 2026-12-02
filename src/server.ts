/**
 * The webhook receiver behind https://ai-newsletter.pwa.pit.world (dev2 edge ->
 * vienna over the tailnet). bl0ggers signs every delivery (Standard Webhooks,
 * @profullstack/webhooks); a verified post.published / post.updated /
 * post.deleted for the `ai` publication updates the mirror, which is rebuilt
 * and republished to c0mpute hosting a few seconds later (bursts coalesce).
 *
 *   POST /webhooks/bl0ggers   the endpoint registered on ai.bl0ggers.com
 *   GET  /healthz             issues, last build, last publish
 *   anything else             301 to the public site
 *
 * An hourly sync pulls from the bl0ggers API as well, so a lost delivery heals.
 */
import { fetchHandler } from '@profullstack/webhooks'
import { loadEnv } from './env.ts'
import { applyEvent } from './ingest.ts'
import { buildAndPublish, state } from './publish.ts'
import { loadIssues, SITE } from './site.ts'
import { sync } from './sync.ts'

loadEnv()

const secret = process.env.BL0GGERS_WEBHOOK_SECRET
if (!secret) {
  console.error('BL0GGERS_WEBHOOK_SECRET is not set')
  process.exit(1)
}

let timer: ReturnType<typeof setTimeout> | null = null
function schedule(reason: string, ms = 5000) {
  if (timer) clearTimeout(timer)
  timer = setTimeout(() => {
    timer = null
    buildAndPublish(reason).catch((e) => console.error(`[server] build/publish failed: ${e?.message ?? e}`))
  }, ms)
}

const seen = new Set<string>() // webhook-id: delivery is at least once
const hook = fetchHandler({
  secret,
  onEvent: async (event: any) => {
    if (seen.has(event.id)) return
    seen.add(event.id)
    if (seen.size > 5000) seen.clear()
    const changed = applyEvent(event)
    console.log(`[webhook] ${event.type} ${event.subject ?? ''} ${changed ? '-> rebuild' : '(ignored)'}`)
    if (changed) schedule(event.type)
  },
})

async function resync(reason: string) {
  try {
    if (await sync()) schedule(reason, 1000)
  } catch (e) {
    console.error(`[sync] ${(e as Error).message}`)
  }
}

const port = Number(process.env.PORT ?? 3296)
const hostname = process.env.HOST ?? '127.0.0.1'
Bun.serve({
  port,
  hostname,
  async fetch(req) {
    const url = new URL(req.url)
    if (url.pathname === '/webhooks/bl0ggers') return hook(req)
    if (url.pathname === '/healthz')
      return Response.json({ ok: true, issues: loadIssues().length, ...state })
    return Response.redirect(SITE, 301)
  },
})
console.log(`[server] listening on ${hostname}:${port}`)

await resync('boot')
schedule('boot', 2000)
setInterval(() => resync('hourly'), 3600_000)
