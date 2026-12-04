/** Generate the one Pacific-date daily trivia round and publish it to pit.world. */
import { generateObjectOn, getAi, type ObjectRequest } from '@profullstack/ai-providers'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export type DailyRound = {
  date: string
  topic: string
  provider: string
  model: string
  questions: Array<{ id: string; prompt: string; options: string[]; answer: number; explanation?: string }>
}
type RoundContent = Omit<DailyRound, 'provider' | 'model'>
type GeneratedRound = { object: RoundContent; provider: string; model: string }
type Generate = (req: ObjectRequest<RoundContent>) => Promise<GeneratedRound>

const roundJsonSchema: Record<string, unknown> = {
  type: 'object',
  properties: {
    date: { type: 'string' },
    topic: { type: 'string', minLength: 1, maxLength: 100 },
    questions: {
      type: 'array', minItems: 10, maxItems: 10,
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          prompt: { type: 'string', minLength: 1, maxLength: 400 },
          options: { type: 'array', minItems: 4, maxItems: 4, items: { type: 'string', minLength: 1, maxLength: 180 } },
          answer: { type: 'integer', minimum: 0, maximum: 3 },
          explanation: { type: 'string', minLength: 1, maxLength: 500 },
        },
        required: ['id', 'prompt', 'options', 'answer', 'explanation'],
        additionalProperties: false,
      },
    },
  },
  required: ['date', 'topic', 'questions'],
  additionalProperties: false,
}

function normalizeRound(value: unknown, day: string): RoundContent {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('round must be a JSON object')
  const input = value as Record<string, unknown>
  if (Object.keys(input).some((key) => !['date', 'topic', 'questions'].includes(key))) throw new Error('round contains extra fields')
  if (input.date !== day) throw new Error('round date does not match the requested date')
  if (typeof input.topic !== 'string' || !input.topic.trim() || input.topic.length > 100) throw new Error('round topic is invalid')
  if (!Array.isArray(input.questions) || input.questions.length !== 10) throw new Error('round must contain exactly ten questions')
  const questions: DailyRound['questions'] = input.questions.map((raw, index) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`question ${index + 1} is not an object`)
    const question = raw as Record<string, unknown>
    if (Object.keys(question).some((key) => !['id', 'prompt', 'options', 'answer', 'explanation'].includes(key))) throw new Error(`question ${index + 1} contains extra fields`)
    if (question.id !== `q${index + 1}` || typeof question.prompt !== 'string' || !question.prompt.trim() || question.prompt.length > 400) throw new Error(`question ${index + 1} has an invalid id or prompt`)
    if (!Array.isArray(question.options) || question.options.length !== 4 || question.options.some((option) => typeof option !== 'string' || !option.trim() || option.length > 180)) throw new Error(`question ${index + 1} must have four short options`)
    if (new Set(question.options.map((option) => String(option).trim().toLocaleLowerCase())).size !== 4) throw new Error(`question ${index + 1} has duplicate options`)
    if (!Number.isInteger(question.answer) || Number(question.answer) < 0 || Number(question.answer) > 3) throw new Error(`question ${index + 1} has an invalid answer index`)
    if (typeof question.explanation !== 'string' || !question.explanation.trim() || question.explanation.length > 500) throw new Error(`question ${index + 1} has an invalid explanation`)
    return {
      id: `q${index + 1}`,
      prompt: question.prompt.trim(),
      options: question.options.map((option) => String(option).trim()),
      answer: Number(question.answer),
      explanation: question.explanation.trim(),
    }
  })
  return { date: day, topic: input.topic.trim(), questions }
}

const prompt = (day: string): ObjectRequest<RoundContent> => ({
  feature: 'daily-games-trivia',
  timeoutMs: 45_000,
  name: 'DailyGamesRound',
  schema: (value) => normalizeRound(value, day),
  jsonSchema: roundJsonSchema,
  models: { anthropic: 'claude-opus-5' },
  maxTokens: 3000,
  temperature: 0.35,
  system: 'Write original, accurate trivia for a short daily browser game about the open web, internet history, browsers, computing culture, and curious science. Use stable facts. Avoid current events, trick wording, disputed claims, copyrighted game worlds, and references to existing quiz brands. Return exactly ten questions with ids q1 through q10. Every question needs one clear correct answer, four distinct short options, a zero-based answer index, and a brief factual explanation. Do not add citations, Markdown, code fences, or extra fields.',
  user: `Create today's original round for ${day}. Return JSON in this shape: {"date":"${day}","topic":"short theme","questions":[{"id":"q1","prompt":"...","options":["...","...","...","..."],"answer":0,"explanation":"..."}]}. Use exactly ten questions.`,
})

function attemptKinds(error: unknown): string {
  const attempts = (error as { attempts?: Array<{ provider?: string; error?: { kind?: string } }> })?.attempts ?? []
  const summary = attempts.map((attempt) => `${attempt.provider ?? 'provider'}:${attempt.error?.kind ?? 'error'}`).join(',')
  return summary || 'no usable provider output'
}

/** c0mpute first with strict JSON validation; then paid fallback providers, preferring Claude Opus 5. */
async function generateRoundWithProviders(request: ObjectRequest<RoundContent>): Promise<GeneratedRound> {
  const ai = getAi()
  try {
    const primary = await ai.run((provider) => generateObjectOn(provider, { ...request, repairs: 0 }), { only: ['c0mpute'], feature: 'daily-games-trivia-c0mpute' })
    return { ...primary.value, provider: primary.provider }
  } catch (primaryError) {
    try {
      const fallback = await ai.run((provider) => generateObjectOn(provider, { ...request, repairs: 1 }), { only: ['anthropic', 'openai'], feature: 'daily-games-trivia-paid-fallback' })
      return { ...fallback.value, provider: fallback.provider }
    } catch (fallbackError) {
      throw new Error(`c0mpute failed (${attemptKinds(primaryError)}); configured paid fallback failed (${attemptKinds(fallbackError)})`)
    }
  }
}

/** c0mpute first with a 45 second request timeout; validate answers before the round can be published. */
export async function draftDailyRound(day: string, generate: Generate = generateRoundWithProviders): Promise<DailyRound> {
  const generated = await generate(prompt(day))
  const content = normalizeRound(generated.object, day)
  return { ...content, provider: generated.provider, model: generated.model }
}

/** One small, explicit paid-fallback smoke check; returns metadata only. */
export async function verifyPaidFallback(): Promise<{ provider: string; model: string }> {
  const { provider, value } = await getAi().run((p) => p.generate({
    feature: 'daily-games-fallback-smoke-check',
    system: 'Reply with exactly OK.',
    user: 'Reply with exactly OK.',
    maxTokens: 8,
    timeoutMs: 30_000,
    models: { anthropic: 'claude-opus-5' },
  }), { only: ['anthropic'], feature: 'daily-games-fallback-smoke-check' })
  if (!value.text.trim()) throw new Error('Anthropic fallback returned no text')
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
