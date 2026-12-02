/**
 * Art for every issue and long read: a 1200x630 image (thumbnail, featured
 * image, og:image), saved as images/<slug>.jpg under the data dir and served
 * by the mirror at https://ai.newsletter.pit.world/img/<slug>.jpg.
 *
 * 1. c0mpute first: Infernet POST /api/chat/image (Z-Image-Turbo on peer
 *    nodes), polled until done or the deadline. There is no paid image
 *    fallback (no working OpenAI key; Claude does not draw).
 * 2. Otherwise procedural art in the house palette, seeded by the title, so a
 *    post is never without a picture. A later c0mpute render replaces it.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { dataDir } from './site.ts'

export const W = 1200
export const H = 630
const INFERNET = process.env.C0MPUTE_URL ?? 'https://infernetprotocol.com'
const STYLE =
  'editorial magazine illustration, bold flat shapes, deep violet, electric green and warm amber palette, subtle print grain, clean composition, no text, no letters, no words, no logos'

export const imagesDir = () => join(dataDir(), 'images')
export const imagePath = (slug: string) => join(imagesDir(), `${slug.replace(/[^a-z0-9-]/gi, '_')}.jpg`)
export const imageUrl = (slug: string) => `https://ai.newsletter.pit.world/img/${slug.replace(/[^a-z0-9-]/gi, '_')}.jpg`
const markerPath = (slug: string) => `${imagePath(slug)}.procedural`

/** True when the slug's image exists and is a c0mpute render (not the procedural stand-in). */
export function hasRender(slug: string): boolean {
  return existsSync(imagePath(slug)) && !existsSync(markerPath(slug))
}

export function promptFor(title: string, kind: 'issue' | 'incident' | 'deep-dive' = 'issue'): string {
  const subject = title.replace(/["“”]/g, '').slice(0, 160)
  const angle =
    kind === 'incident'
      ? 'a tense cybersecurity scene, an autonomous AI agent as a glowing abstract figure moving through server corridors'
      : kind === 'deep-dive'
        ? 'a conceptual scene explaining a technology story'
        : 'a morning news collage of AI breakthroughs'
  return `${STYLE}. ${angle}. Theme: ${subject}`
}

async function c0mputeRender(prompt: string, deadlineMs: number): Promise<Uint8Array | null> {
  const key = process.env.C0MPUTE_API_KEY
  if (!key) return null
  const headers = { authorization: `Bearer ${key}`, 'content-type': 'application/json' }
  let poll = ''
  try {
    const r = await fetch(`${INFERNET}/api/chat/image`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ prompt, size: 'landscape' }),
      signal: AbortSignal.timeout(60_000),
    })
    const body: any = await r.json().catch(() => ({}))
    poll = body?.poll ?? ''
    if (!poll) {
      console.error(`[art] c0mpute refused: ${r.status} ${JSON.stringify(body).slice(0, 160)}`)
      return null
    }
  } catch (e) {
    console.error(`[art] c0mpute start failed: ${(e as Error).message}`)
    return null
  }
  let last = ''
  while (Date.now() < deadlineMs) {
    await Bun.sleep(15_000)
    try {
      const r = await fetch(`${INFERNET}${poll}`, { headers, signal: AbortSignal.timeout(120_000) })
      if (r.status === 200 && (r.headers.get('content-type') ?? '').startsWith('image/')) return new Uint8Array(await r.arrayBuffer())
      const body: any = await r.json().catch(() => ({}))
      if (r.status !== 202) {
        console.error(`[art] c0mpute job failed: ${r.status} ${JSON.stringify(body).slice(0, 160)}`)
        return null
      }
      const s = `${body.stage ?? ''} #${body.queue_position ?? '-'}`
      if (s !== last) console.log(`[art] c0mpute ${s} (${body.seconds ?? '?'}s)`)
      last = s
    } catch {
      // a slow poll is not a failure; keep going until the deadline
    }
  }
  console.error('[art] c0mpute render missed its deadline')
  return null
}

function toJpeg(input: string, out: string): boolean {
  const r = spawnSync(process.env.FFMPEG ?? 'ffmpeg', ['-y', '-loglevel', 'error', '-i', input, '-vf', `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H}`, '-q:v', '4', out])
  if (r.status !== 0) console.error(`[art] ffmpeg: ${r.stderr?.toString().slice(0, 200)}`)
  return r.status === 0 && existsSync(out)
}

/* ---------- procedural art ---------- */

function rng(seed: string) {
  let h = 2166136261
  for (const c of seed) h = Math.imul(h ^ c.charCodeAt(0), 16777619)
  return () => {
    h += 0x6d2b79f5
    let t = h
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const PALETTES: [number, number, number][][] = [
  [[20, 12, 48], [91, 61, 245], [57, 255, 170], [255, 186, 73]],
  [[10, 18, 32], [0, 140, 255], [157, 140, 255], [255, 92, 138]],
  [[24, 10, 30], [190, 60, 255], [255, 210, 80], [60, 230, 200]],
  [[8, 24, 22], [20, 180, 120], [180, 255, 90], [120, 100, 255]],
]

/** A title-seeded generative image: gradient field, glowing arcs, a node network, print grain. Returns PPM bytes. */
export function procedural(seedText: string): Uint8Array {
  const rand = rng(seedText)
  const pal = PALETTES[Math.floor(rand() * PALETTES.length)]
  const [bg, a, b, c] = pal
  const px = new Float32Array(W * H * 3)
  const angle = rand() * Math.PI * 2
  const ca = Math.cos(angle), sa = Math.sin(angle)
  // gradient field: background toward a darkened accent
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const t = Math.min(1, Math.max(0, ((x / W - 0.5) * ca + (y / H - 0.5) * sa) + 0.5))
      const i = (y * W + x) * 3
      for (let k = 0; k < 3; k++) px[i + k] = bg[k] * (1 - t * 0.6) + a[k] * 0.35 * t
    }
  const glow = (cx: number, cy: number, r: number, col: number[], strength: number) => {
    const x0 = Math.max(0, Math.floor(cx - r * 2)), x1 = Math.min(W, Math.ceil(cx + r * 2))
    const y0 = Math.max(0, Math.floor(cy - r * 2)), y1 = Math.min(H, Math.ceil(cy + r * 2))
    for (let y = y0; y < y1; y++)
      for (let x = x0; x < x1; x++) {
        const d2 = ((x - cx) ** 2 + (y - cy) ** 2) / (r * r)
        const f = strength * Math.exp(-d2 * 1.6)
        if (f < 0.004) continue
        const i = (y * W + x) * 3
        for (let k = 0; k < 3; k++) px[i + k] += col[k] * f
      }
  }
  // soft orbs
  for (let n = 0; n < 5; n++) glow(rand() * W, rand() * H, 80 + rand() * 220, [a, b, c][n % 3], 0.35 + rand() * 0.35)
  // rings
  const ring = (cx: number, cy: number, r: number, w: number, col: number[], s: number) => {
    for (let y = Math.max(0, Math.floor(cy - r - w * 3)); y < Math.min(H, cy + r + w * 3); y++)
      for (let x = Math.max(0, Math.floor(cx - r - w * 3)); x < Math.min(W, cx + r + w * 3); x++) {
        const d = Math.abs(Math.hypot(x - cx, y - cy) - r) / w
        const f = s * Math.exp(-d * d)
        if (f < 0.01) continue
        const i = (y * W + x) * 3
        for (let k = 0; k < 3; k++) px[i + k] += col[k] * f
      }
  }
  const rc = { x: W * (0.55 + rand() * 0.3), y: H * (0.3 + rand() * 0.4) }
  for (let n = 0; n < 4; n++) ring(rc.x, rc.y, 70 + n * (45 + rand() * 30), 1.6 + rand() * 2.5, [b, c, a][n % 3], 0.55)
  // node network
  const nodes = Array.from({ length: 22 }, () => ({ x: rand() * W, y: rand() * H }))
  const line = (p: { x: number; y: number }, q: { x: number; y: number }, col: number[], s: number) => {
    const len = Math.hypot(q.x - p.x, q.y - p.y)
    for (let t = 0; t <= len; t += 0.7) {
      const x = Math.round(p.x + ((q.x - p.x) * t) / len), y = Math.round(p.y + ((q.y - p.y) * t) / len)
      if (x < 0 || y < 0 || x >= W || y >= H) continue
      const i = (y * W + x) * 3
      for (let k = 0; k < 3; k++) px[i + k] += col[k] * s
    }
  }
  for (const p of nodes)
    for (const q of nodes) if (p !== q && Math.hypot(p.x - q.x, p.y - q.y) < 190 && rand() < 0.5) line(p, q, c, 0.12)
  for (const p of nodes) glow(p.x, p.y, 7 + rand() * 9, c, 0.9)
  // grain + vignette + clamp
  const out = new Uint8Array(W * H * 3)
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const v = 1 - 0.35 * (((x / W - 0.5) ** 2 + (y / H - 0.5) ** 2) * 2)
      const g = (rand() - 0.5) * 14
      const i = (y * W + x) * 3
      for (let k = 0; k < 3; k++) out[i + k] = Math.max(0, Math.min(255, px[i + k] * v + g))
    }
  const header = new TextEncoder().encode(`P6\n${W} ${H}\n255\n`)
  const buf = new Uint8Array(header.length + out.length)
  buf.set(header)
  buf.set(out, header.length)
  return buf
}

/**
 * Make sure `slug` has art. Tries c0mpute until `deadlineMs`; falls back to
 * procedural art (only if there is no image yet). Returns how the image was made.
 */
export async function ensureArt(
  slug: string,
  title: string,
  kind: 'issue' | 'incident' | 'deep-dive',
  deadlineMs: number,
): Promise<'c0mpute' | 'procedural' | 'kept'> {
  mkdirSync(imagesDir(), { recursive: true })
  const out = imagePath(slug)
  if (hasRender(slug)) return 'kept'
  const png = deadlineMs > Date.now() ? await c0mputeRender(promptFor(title, kind), deadlineMs) : null
  if (png) {
    const tmp = `${out}.png`
    writeFileSync(tmp, png)
    const tmpJpg = `${out}.tmp.jpg`
    const ok = toJpeg(tmp, tmpJpg)
    rmSync(tmp, { force: true })
    if (ok) {
      renameSync(tmpJpg, out)
      rmSync(markerPath(slug), { force: true })
      console.log(`[art] c0mpute render saved ${out}`)
      return 'c0mpute'
    }
  }
  if (existsSync(out)) return 'kept'
  const ppm = `${out}.ppm`
  writeFileSync(ppm, procedural(`${slug}|${title}`))
  const tmpJpg = `${out}.tmp.jpg`
  const ok = toJpeg(ppm, tmpJpg)
  rmSync(ppm, { force: true })
  if (!ok) throw new Error('could not encode procedural art')
  renameSync(tmpJpg, out)
  writeFileSync(markerPath(slug), '')
  console.log(`[art] procedural art saved ${out}`)
  return 'procedural'
}

export function readImage(slug: string): Uint8Array | null {
  return existsSync(imagePath(slug)) ? readFileSync(imagePath(slug)) : null
}
