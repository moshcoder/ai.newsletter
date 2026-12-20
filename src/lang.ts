/**
 * The newsletter is English. Small peer models drift into the language of
 * their sources: one Japanese headline at the top of the list once produced a
 * whole issue in Japanese and Chinese, which then went to every subscriber.
 * The prompt asks for English; this check is what actually enforces it.
 */

// Letters from scripts that are not Latin: CJK, kana, Hangul, Cyrillic,
// Greek, Arabic, Hebrew, Thai, Devanagari. Punctuation and digits don't count.
const FOREIGN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Thai}\p{Script=Devanagari}]/gu
const LETTER = /\p{L}/gu

/** Share of letters that are not Latin script, 0..1. Links and URLs are ignored. */
export function foreignRatio(text: string): number {
  const plain = text
    .replace(/\[\[[^\]]*\]\]\([^)]*\)/g, '') // our [[host]](url) citations
    .replace(/\]\([^)]*\)/g, ']')
    .replace(/https?:\/\/\S+/g, '')
  const letters = plain.match(LETTER)?.length ?? 0
  if (!letters) return 0
  return (plain.match(FOREIGN)?.length ?? 0) / letters
}

/** True when the text reads as English: at most 2% non-Latin letters (room for a quoted name). */
export function isEnglish(text: string, max = 0.02): boolean {
  return foreignRatio(text) <= max
}

export const ENGLISH_RULE =
  'Write everything in English, including the title. When an item is in another language, translate what it says into English; never copy non-English text into the issue.'
