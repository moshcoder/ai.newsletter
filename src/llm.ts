/**
 * Text generation for the writers: c0mpute only. House rule since 2026-12-25:
 * nothing that serves users calls OpenAI or Claude. A 4B peer model sometimes
 * answers fine and still writes junk (no title, three citations), which the
 * router cannot see, so the callers check the result and ask again. They never
 * switch to a paid provider: when every try fails, the job fails and says so.
 *
 * (Until 2026-12-29 the last try went to Anthropic. That key was revoked, so the
 * day two c0mpute drafts came up short the issue did not ship at all.)
 */
import { generateText, type TextRequest } from '@profullstack/ai-providers'

export async function llm(req: TextRequest): Promise<{ text: string; provider: string; model: string }> {
  const r = await generateText({ ...req, only: ['c0mpute'] })
  return { text: r.text, provider: r.provider, model: r.model }
}
