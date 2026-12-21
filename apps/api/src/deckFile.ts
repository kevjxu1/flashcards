import type { CardInput, DeckFile } from '@flashcards/contracts'

export const limits = {
  name: 120,
  cardSide: 10_000,
  importCards: 2_000,
  importBytes: 5 * 1024 * 1024,
} as const

const format = 'flashcards-deck'
const version = 1

export type ParsedDeckFile = { ok: true; name: string; cards: CardInput[] } | { ok: false; error: string }

export function toDeckFile(name: string, cards: readonly CardInput[]): DeckFile {
  return { format, version, name, cards: cards.map(({ front, back }) => ({ front, back })) }
}

const fail = (error: string): ParsedDeckFile => ({ ok: false, error })
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

// The same rules as the deck and card routes. Returns what is wrong, or nothing when the text is fine.
function textProblem(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return 'is missing or is not text'
  if (!/\S/.test(value)) return 'is empty'
  if (value.includes('\u0000')) return 'contains a character that is not allowed'
  // Counts characters rather than UTF-16 units, so an emoji counts once, as it does for typed input.
  if (value.length > max && [...value].length > max) return `is too long (the limit is ${max.toLocaleString('en-US')} characters)`
  return undefined
}

// Never repeats file content in a message, because the file is not trusted.
export function parseDeckFile(value: unknown): ParsedDeckFile {
  if (!isRecord(value) || value.format !== format) return fail('This is not a Flashcards deck file.')
  if (value.version !== version) {
    return fail(typeof value.version === 'number' && value.version > version
      ? 'This file was made by a newer version of Flashcards and cannot be imported.'
      : 'This deck file has an unsupported version.')
  }
  const nameProblem = textProblem(value.name, limits.name)
  if (nameProblem) return fail(`The deck name ${nameProblem}.`)
  if (!Array.isArray(value.cards)) return fail('The file has no list of cards.')
  if (value.cards.length > limits.importCards) {
    return fail(`The file has too many cards (the limit is ${limits.importCards.toLocaleString('en-US')}).`)
  }

  const cards: CardInput[] = []
  for (const [index, card] of (value.cards as unknown[]).entries()) {
    if (!isRecord(card)) return fail(`Card ${index + 1} must have a front and a back.`)
    for (const side of ['front', 'back'] as const) {
      const problem = textProblem(card[side], limits.cardSide)
      if (problem) return fail(`Card ${index + 1}: the ${side} ${problem}.`)
    }
    cards.push({ front: card.front as string, back: card.back as string })
  }
  return { ok: true, name: (value.name as string).trim(), cards }
}
