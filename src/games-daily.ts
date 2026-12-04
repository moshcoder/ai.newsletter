/** Generate the one Pacific-date daily trivia round and publish it to pit.world. */
import { getAi, type TextRequest } from '@profullstack/ai-providers'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { llm } from './llm.ts'

export type DailyRound = {
  date: string
  topic: string
  provider: string
  model: string
  questions: Array<{ id: string; prompt: string; options: string[]; answer: number; explanation?: string }>
}
type TextResult = { text: string; provider: string; model: string }
type Generate = (req: TextRequest, opts?: { forcePaid?: boolean }) => Promise<TextResult>

const prompt = (day: string): TextRequest => ({
  feature: 'daily-games-trivia',
  timeoutMs: 45_000,
  maxTokens: 2200,
  temperature: 0.7,
  json: true,
  system: 'Write original, accurate trivia for a short daily browser game about the open web, internet history, browsers, computing culture, and curious science. Use stable facts. Avoid current events, trick wording, disputed claims, copyrighted game worlds, and references to existing quiz brands. Output only a JSON object with date, topic, and questions. Include exactly 10 questions; each has id q1 through q10, a short prompt, exactly four distinct answer options, answer as a zero-based integer, and a brief factual explanation. Do not include Markdown or extra keys.',
  user: `Create today's original round for ${day}. Return JSON in this shape: {"date":"${day}","topic":"short theme","questions":[{"id":"q1","prompt":"...","options":["...","...","...","..."],"answer":0,"explanation":"..."}]}. Use exactly ten questions.`,
})

function parseRound(text: string, day: string, provider: string, model: string): DailyRound | null {
  const cleaned = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim()
  let value: any
  try { value = JSON.parse(cleaned) } catch { return null }
  if (value?.date !== day || typeof value.topic !== 'string' || !value.topic.trim() || value.topic.length > 100 || !Array.isArray(value.questions) || value.questions.length !== 10) return null
  const ids = new Set<string>()
  const questions = []
  for (let i = 0; i < value.questions.length; i++) {
    const q = value.questions[i]
    if (!q || q.id !== `q${i + 1}` || ids.has(q.id) || typeof q.prompt !== 'string' || !q.prompt.trim() || q.prompt.length > 400 || !Array.isArray(q.options) || q.options.length !== 4 || q.options.some((x: unknown) => typeof x !== 'string' || !x.trim() || x.length > 180) || new Set(q.options).size !== 4 || !Number.isInteger(q.answer) || q.answer < 0 || q.answer > 3) return null
    ids.add(q.id)
    questions.push({ id: q.id, prompt: q.prompt.trim(), options: q.options.map((x: string) => x.trim()), answer: q.answer, ...(typeof q.explanation === 'string' ? { explanation: q.explanation.trim().slice(0, 500) } : {}) })
  }
  return { date: day, topic: value.topic.trim(), provider, model, questions }
}

/** c0mpute first with a 45 second request timeout; use a configured paid provider only if its result fails validation. */
export async function draftDailyRound(day: string, generate: Generate = llm): Promise<DailyRound> {
  const request = prompt(day)
  let firstError = 'c0mpute did not return a valid ten-question round'
  try {
    const first = await generate(request)
    const round = parseRound(first.text, day, first.provider, first.model)
    if (round) return round
    firstError = `${first.provider} returned an invalid round`
  } catch (error) {
    firstError = error instanceof Error ? error.message : 'c0mpute round generation failed'
  }

  // The normal router already tries its configured fallback when c0mpute errors.
  // If the returned content is malformed, one explicit paid-provider retry gives
  // the round a clean second chance while still requiring a configured key.
  const { provider, value } = await getAi().run((p) => p.generate(request), { only: ['openai', 'anthropic'], feature: 'daily-games-trivia-validation-retry' })
  const round = parseRound(value.text, day, provider, value.model)
  if (!round) throw new Error(`${firstError}; paid fallback returned an invalid round`)
  return round
}

/** One small, explicit paid-fallback smoke check; returns metadata only. */
export async function verifyPaidFallback(): Promise<{ provider: string; model: string }> {
  const { provider, value } = await getAi().run((p) => p.generate({
    feature: 'daily-games-fallback-smoke-check',
    system: 'Reply with exactly OK.',
    user: 'Reply with exactly OK.',
    maxTokens: 8,
    timeoutMs: 30_000,
  }), { only: ['openai', 'anthropic'], feature: 'daily-games-fallback-smoke-check' })
  return { provider, model: value.model }
}

export function gameEmailBody(round: { date: string; topic: string; questions: Array<{ prompt: string; options: string[] }> }, promoMarkdown = ''): string {
  const choices = ['A', 'B', 'C', 'D']
  const questions = round.questions.map((q, index) => `${index + 1}. ${q.prompt}\n${q.options.map((option, i) => `   ${choices[i]}. ${option}`).join('\n')}`).join('\n\n')
  return [
    `## Today's quick round: ${round.topic}`,
    'Ten original questions, one cup of coffee. Pick your answers, then open the round to save your score on today’s leaderboard. No prizes or payouts.',
    questions,
    `[Play today's round and save your score](https://pit.world/games/?utm_source=daily-games&utm_medium=email&utm_campaign=${round.date})`,
    'You asked for one short daily game. Every game email includes a one-click unsubscribe.',
    promoMarkdown.trim(),
  ].filter(Boolean).join('\n\n') + '\n'
}

export async function publishDailyRound(round: DailyRound, options: { token?: string; fetchImpl?: typeof fetch; baseUrl?: string } = {}): Promise<boolean> {
  const token = options.token ?? process.env.PIT_ADMIN_TOKEN ?? readPitAdminToken()
  if (!token) throw new Error('PIT_ADMIN_TOKEN is not set')
  const response = await (options.fetchImpl ?? fetch)(`${options.baseUrl ?? 'https://pit.world'}/api/admin/games/round`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(round),
    signal: AbortSignal.timeout(15_000),
  })
  const body = await response.json().catch(() => ({})) as { created?: boolean; error?: string }
  if (!response.ok) throw new Error(`pit.world round publish failed (${response.status}): ${body.error ?? 'unknown error'}`)
  return body.created === true
}

/** Read PIT_ADMIN_TOKEN from the existing prod vault without persisting it. */
function readPitAdminToken(): string | null {
  const base = process.env.XDG_RUNTIME_DIR ?? process.env.AI_NEWSLETTER_DATA ?? join(homedir(), '.local', 'share', 'ai-newsletter')
  mkdirSync(base, { recursive: true, mode: 0o700 })
  const dir = mkdtempSync(join(base, 'pit-admin-'))
  const file = join(dir, 'env')
  try {
    chmodSync(dir, 0o700)
    const result = Bun.spawnSync({ cmd: ['logicsrc', 'teams', 'pull', 'profullstack', 'pit-world', 'prod', '--env', file], stdout: 'ignore', stderr: 'ignore' })
    if (result.exitCode !== 0) return null
    const line = readFileSync(file, 'utf8').split('\n').find((item) => item.startsWith('PIT_ADMIN_TOKEN='))
    return line?.slice('PIT_ADMIN_TOKEN='.length).replace(/^['"]|['"]$/g, '') || null
  } catch { return null }
  finally {
    try { writeFileSync(file, '0'.repeat(256), { mode: 0o600 }) } catch {}
    rmSync(dir, { recursive: true, force: true })
  }
}
