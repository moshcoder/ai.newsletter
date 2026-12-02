/**
 * Pull every published issue from ai.bl0ggers.com and store it on the mirror.
 * The webhook is the fast path; this is the safety net (boot, hourly, and by
 * hand), so a delivery that never arrived still shows up.
 *
 *   bun src/sync.ts             pull, rebuild, publish
 *   bun src/sync.ts --no-publish
 */
import { loadEnv } from './env.ts'
import { toIssue, type BlPost } from './ingest.ts'
import { loadIssues, removeIssue, saveIssue } from './site.ts'

loadEnv()

async function api<T>(path: string): Promise<T> {
  const base = process.env.BL0GGERS_BASE ?? 'https://ai.bl0ggers.com'
  const key = process.env.BL0GGERS_API_KEY
  if (!key) throw new Error('BL0GGERS_API_KEY is not set')
  const r = await fetch(`${base}${path}`, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(30_000) })
  const body = await r.json().catch(() => ({}))
  if (!r.ok || !body?.ok) throw new Error(`bl0ggers ${path} ${r.status}: ${JSON.stringify(body).slice(0, 200)}`)
  return body.data as T
}

/** Returns true when anything changed. */
export async function sync(): Promise<boolean> {
  const list = [
    ...(await api<BlPost[]>('/api/v1/posts?channel=newsletter&status=published&limit=500')),
    ...(await api<BlPost[]>('/api/v1/posts?channel=blog&status=published&limit=500')),
  ]
  const have = new Map(loadIssues().map((i) => [i.id, i]))
  let changed = false
  for (const p of list) {
    const known = have.get(p.id)
    have.delete(p.id)
    const full = await api<BlPost>(`/api/v1/posts/${p.id}`)
    const issue = toIssue(full)
    if (!issue) continue
    if (known && JSON.stringify(known) === JSON.stringify(issue)) continue
    saveIssue(issue)
    changed = true
  }
  for (const gone of have.keys()) changed = removeIssue(gone) || changed // deleted or unpublished on bl0ggers
  return changed
}

if (import.meta.main) {
  const changed = await sync()
  console.log(`[sync] ${changed ? 'changed' : 'up to date'}: ${loadIssues().length} issues`)
  if (!process.argv.includes('--no-publish')) {
    const { buildAndPublish } = await import('./publish.ts')
    await buildAndPublish('sync')
  }
}
