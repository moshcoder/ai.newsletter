import { describe, expect, test } from 'bun:test'
import { foreignRatio, isEnglish } from '../src/lang.ts'
import { promptFor } from '../src/write.ts'

describe('English gate', () => {
  test('the 2026-12-20 Japanese issue is rejected', () => {
    const t = 'GPT‑6.3 Astra Ultra “降智”？ユーザーが旧版 Codex に戻し、コスト削減で勝つ'
    expect(isEnglish(t)).toBe(false)
    expect(foreignRatio('小型モデルで高効率 AI。 [[kingy.ai]](https://kingy.ai/x)')).toBeGreaterThan(0.5)
  })
  test('normal English issue passes, links ignored', () => {
    const t = '## Top story\nGoogle swaps Gemini Hydrogen for Helium [[例え.jp]](https://例え.jp/a) at $1.50/$7.50 per 1M tokens.'
    expect(isEnglish(t)).toBe(true)
  })
  test('one quoted foreign word in a long English issue still passes', () => {
    expect(isEnglish(`${'The model shipped today with new pricing and tools. '.repeat(20)}Users called it 降智.`)).toBe(true)
  })
  test('prompt demands English', () => {
    const { system } = promptFor([{ section: 'news', title: 'x', url: 'https://a.b' } as any], '2026-12-20')
    expect(system).toContain('in English')
  })
})
