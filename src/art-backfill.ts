/**
 * Give every stored issue and long read its art, then upgrade the stand-ins.
 *
 *   bun src/art-backfill.ts            pass 1: procedural art for anything without an
 *                                      image + set image_url on bl0ggers (fast)
 *   bun src/art-backfill.ts --render   pass 2: replace procedural art with c0mpute
 *                                      renders, one at a time (the image queue is shared)
 *
 * Every change is a PATCH of the post's image_url on bl0ggers, so the receiver
 * gets post.updated and rebuilds + republishes the mirror. This process never
 * publishes to c0mpute hosting itself: one publisher per identity.
 */
import { loadEnv } from './env.ts'
import { ensureArt, hasRender, imageUrl } from './art.ts'
import { loadIssues, type StoredIssue } from './site.ts'

loadEnv()
const render = process.argv.includes('--render')

const kindOf = (i: StoredIssue) =>
  i.channel === 'blog' ? ((i.tags ?? []).includes('ai-incidents') ? 'incident' : 'deep-dive') : 'issue'

async function patchImage(id: string, url: string): Promise<boolean> {
  const base = process.env.BL0GGERS_BASE ?? 'https://ai.bl0ggers.com'
  const r = await fetch(`${base}/api/v1/posts/${id}`, {
    method: 'PATCH',
    headers: { authorization: `Bearer ${process.env.BL0GGERS_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({ image_url: url }),
    signal: AbortSignal.timeout(60_000),
  }).catch(() => null)
  const ok = !!r?.ok
  if (!ok) console.error(`[art-backfill] PATCH ${id} failed: ${r?.status}`)
  return ok
}

async function main() {
  // the site banner rides along (no post of its own)
  await ensureArt('_banner', 'AI News Daily: what shipped in AI today, every morning', 'issue', render ? Date.now() + 40 * 60_000 : 0)
  const items = loadIssues()
  let n = 0
  for (const i of items) {
    if (render && hasRender(i.slug)) continue
    const how = await ensureArt(i.slug, i.title, kindOf(i), render ? Date.now() + 40 * 60_000 : 0)
    // pass 1 sets the URL once; pass 2 bumps ?v so bl0ggers sends post.updated and the mirror rebuilds
    if (!render || how === 'c0mpute') {
      const url = render ? `${imageUrl(i.slug)}?v=${Date.now().toString(36)}` : imageUrl(i.slug)
      if (await patchImage(i.id, url)) n++
    }
    console.log(`[art-backfill] ${i.slug}: ${how}`)
  }
  console.log(`[art-backfill] done: ${n} posts updated of ${items.length}`)
}

main().catch((e) => {
  console.error(`[art-backfill] FAILED: ${e?.message ?? e}`)
  process.exit(1)
})
