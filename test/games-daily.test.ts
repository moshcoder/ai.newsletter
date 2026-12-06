import { describe, expect, it } from 'bun:test'
import { draftDailyRound, gameEmailBody, publishDailyRound } from '../src/games-daily.ts'

const content = (day: string) => JSON.stringify({
  date: day,
  topic: 'Internet beginnings',
  questions: Array.from({ length: 10 }, (_, i) => ({ id: `q${i + 1}`, prompt: `Question ${i + 1}?`, options: ['Alpha', 'Beta', 'Gamma', 'Delta'], answer: i % 4, explanation: 'A stable fact.' })),
})

describe('daily games generation and publishing', () => {
  it('asks the house router for c0mpute-first JSON and validates the round', async () => {
    let request: any
    const round = await draftDailyRound('2026-12-04', async (req) => {
      request = req
      return { object: JSON.parse(content('2026-12-04')), provider: 'c0mpute', model: 'qwen-test' }
    })
    expect(request.timeoutMs).toBe(45_000)
    expect(request.feature).toBe('daily-games-trivia')
    expect(request.models).toEqual({ anthropic: 'claude-opus-5' })
    expect(request.temperature).toBeUndefined()
    expect(request.jsonSchema.properties.questions.minItems).toBe(10)
    expect(request.schema(JSON.parse(content('2026-12-04'))).questions).toHaveLength(10)
    expect(round.questions).toHaveLength(10)
    expect(round.provider).toBe('c0mpute')
  })

  it('includes the full question round and choices in email without revealing answer keys', () => {
    const round = JSON.parse(content('2026-12-04'))
    const email = gameEmailBody(round, '### More from the network\n- A useful tool')
    expect(email).toContain("Today's quick round: Internet beginnings")
    expect(email).toContain('10. Question 10?')
    expect(email).toContain('A. Alpha')
    expect(email).not.toContain('"answer"')
    expect(email).not.toContain('A stable fact.')
    expect(email).toContain('https://pwamart.com/games?utm_source=daily-games')
    expect(email).not.toContain('pit.world/games')
    expect(email.trim().endsWith('- A useful tool')).toBe(true)
  })

  it('publishes with the admin token and reports idempotent insert status', async () => {
    const round = JSON.parse(content('2026-12-04'))
    let init: RequestInit | undefined
    const created = await publishDailyRound(round, {
      token: 'secret-token',
      baseUrl: 'https://pit.example',
      fetchImpl: async (_url, request) => { init = request; return Response.json({ created: true }, { status: 201 }) },
    })
    expect(created).toBe(true)
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer secret-token')
    expect(JSON.parse(String(init?.body)).date).toBe('2026-12-04')
  })
})
