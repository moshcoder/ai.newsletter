/**
 * Build the mirror and push it to c0mpute hosting as the site "ai-newsletter"
 * (custom domain ai.newsletter, the Moshpit name behind ai.newsletter.pit.world).
 *
 * The publisher runs with its OWN c0mpute identity (XDG dirs under the data
 * dir), never the node's: two processes on one libp2p key fight over the peer
 * id. Same identity + same --name = a new version of the same site, same id.
 * It runs on vienna, never dev2 (standing rule: no c0mpute hosting work there).
 *
 * `hosting publish` stays up until three hosting nodes hold copies. A newer
 * build while one is still running restarts it, since only the latest matters.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { appendFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { build, dataDir } from './site.ts'

const SITE_NAME = process.env.C0MPUTE_SITE_NAME ?? 'ai-newsletter'
const DOMAIN = process.env.C0MPUTE_SITE_DOMAIN ?? 'ai.newsletter'
const BIN = process.env.C0MPUTE_BIN ?? 'c0mpute'

let child: ChildProcess | null = null
export const state = { lastBuild: '', lastPublishStart: '', lastPublishExit: '' as string, siteId: '' }

function log(line: string) {
  const s = `${new Date().toISOString()} ${line}`
  console.log(s)
  try {
    appendFileSync(join(dataDir(), 'publish.log'), `${s}\n`)
  } catch {}
}

export async function buildAndPublish(reason: string): Promise<void> {
  const n = await build()
  state.lastBuild = new Date().toISOString()
  log(`[publish] built ${n} issues (${reason})`)
  if (process.env.AI_NEWSLETTER_NO_PUBLISH === '1') return
  if (child && child.exitCode === null) {
    log('[publish] newer build: restarting the running publish')
    child.kill('SIGTERM')
  }
  const node = join(dataDir(), 'node')
  mkdirSync(join(node, 'data'), { recursive: true })
  mkdirSync(join(node, 'config'), { recursive: true })
  const args = ['hosting', 'publish', join(dataDir(), 'site'), '--name', SITE_NAME, '--domain', DOMAIN, '--wait-secs', '1800']
  state.lastPublishStart = new Date().toISOString()
  const p = spawn(BIN, args, {
    env: {
      ...process.env,
      XDG_DATA_HOME: join(node, 'data'),
      XDG_CONFIG_HOME: join(node, 'config'),
      RUST_LOG: process.env.RUST_LOG ?? 'warn',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child = p
  const onLine = (buf: Buffer) => {
    for (const line of buf.toString().split('\n')) {
      const m = line.match(/as site ([0-9a-f]{20})/)
      if (m) state.siteId = m[1]
      if (/published|copies|replicat|error|warn|url:/i.test(line)) log(`[c0mpute] ${line.trim()}`)
    }
  }
  p.stdout?.on('data', onLine)
  p.stderr?.on('data', onLine)
  p.on('exit', (code, sig) => {
    state.lastPublishExit = `${new Date().toISOString()} code=${code} sig=${sig ?? ''}`
    log(`[publish] hosting publish exited code=${code} ${sig ?? ''}`)
    if (child === p) child = null
  })
}

if (import.meta.main) {
  buildAndPublish('manual').catch((e) => {
    console.error(e)
    process.exit(1)
  })
}
