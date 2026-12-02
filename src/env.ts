import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'

/** Loads KEY=value lines from $AI_NEWSLETTER_ENV (default ~/.local/share/ai-newsletter/env) without overriding the environment. */
export function loadEnv(file = process.env.AI_NEWSLETTER_ENV ?? `${homedir()}/.local/share/ai-newsletter/env`): void {
  if (!existsSync(file)) return
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/)
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '')
  }
}
