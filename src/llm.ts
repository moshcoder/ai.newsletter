/**
 * Text generation for the writers. Normally the house router: c0mpute first,
 * paid fallback only when c0mpute errors. But a 4B peer model sometimes
 * answers fine and still writes junk (no title, three citations), which the
 * router cannot see. After our own quality check fails twice, the last try goes
 * straight to Anthropic (the only working paid key) so the 6am issue still ships.
 */
import { generateText, getAi, type TextRequest } from '@profullstack/ai-providers'

export async function llm(req: TextRequest, opts: { forcePaid?: boolean } = {}): Promise<{ text: string; provider: string; model: string }> {
  if (!opts.forcePaid) {
    const r = await generateText(req)
    return { text: r.text, provider: r.provider, model: r.model }
  }
  const r = await getAi().run((p: any) => p.generate(req), { only: ['anthropic'] })
  return { text: (r.value as any).text, provider: r.provider, model: (r.value as any).model }
}
