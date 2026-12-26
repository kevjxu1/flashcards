import { describe, expect, test } from 'vitest'
import { parseDeckFile, toDeckFile } from '../src/deckFile.js'
import { limits } from '../src/limits.js'

const valid = {
  format: 'flashcards-deck',
  version: 1,
  name: '  Xin ch\u00e0o \u4f60\u597d  ',
  cards: [{ front: 'Xin ch\u00e0o\n  Hello', back: '\ud83d\udc4b \u4f60\u597d' }, { front: 'B', back: 'b' }],
}

const rejected = (change: object) => {
  const result = parseDeckFile({ ...valid, ...change })
  return result.ok ? undefined : result.error
}

describe('parseDeckFile', () => {
  test('accepts a valid file, trims the name, keeps card text and order, and ignores extra fields', () => {
    const result = parseDeckFile({ ...valid, extra: true, cards: valid.cards.map((card) => ({ ...card, id: 'x' })) })
    expect(result).toEqual({ ok: true, name: 'Xin ch\u00e0o \u4f60\u597d', cards: valid.cards })
    expect(parseDeckFile({ ...valid, cards: [] })).toMatchObject({ ok: true, cards: [] })
  })

  test('round-trips what export writes', () => {
    const file = toDeckFile('Deck', [{ front: 'F', back: 'B' }])
    expect(parseDeckFile(JSON.parse(JSON.stringify(file)))).toEqual({ ok: true, name: 'Deck', cards: file.cards })
  })

  test('rejects files that are not deck files or are from another version', () => {
    for (const value of [null, [], 'text', 7, {}, { ...valid, format: 'other' }]) {
      expect(parseDeckFile(value)).toEqual({ ok: false, error: 'This is not a Flashcards deck file.' })
    }
    expect(rejected({ version: 2 })).toMatch(/newer version/)
    expect(rejected({ version: 0 })).toMatch(/unsupported version/)
    expect(rejected({ version: '1' })).toMatch(/unsupported version/)
  })

  test('rejects a bad deck name', () => {
    expect(rejected({ name: undefined })).toBe('The deck name is missing or is not text.')
    expect(rejected({ name: ' \n ' })).toBe('The deck name is empty.')
    expect(rejected({ name: 'a\u0000b' })).toMatch(/character that is not allowed/)
    expect(rejected({ name: 'a'.repeat(limits.name + 1) })).toMatch(/too long/)
    expect(rejected({ name: 'a'.repeat(limits.name) })).toBeUndefined()
  })

  test('limits the number of cards', () => {
    const card = { front: 'F', back: 'B' }
    expect(rejected({ cards: undefined })).toBe('The file has no list of cards.')
    expect(rejected({ cards: Array.from({ length: limits.cardsPerDeck + 1 }, () => card) }))
      .toBe('The file has too many cards (the limit is 200).')
    expect(rejected({ cards: Array.from({ length: limits.cardsPerDeck }, () => card) })).toBeUndefined()
  })

  test('names the first bad card and side, without repeating file content', () => {
    const good = { front: 'F', back: 'B' }
    expect(rejected({ cards: [good, 'secret'] })).toBe('Card 2 must have a front and a back.')
    expect(rejected({ cards: [good, { front: 'F' }] })).toBe('Card 2: the back is missing or is not text.')
    expect(rejected({ cards: [{ front: '  ', back: 'B' }, good] })).toBe('Card 1: the front is empty.')
    expect(rejected({ cards: [{ front: 'F', back: 'x\u0000' }] })).toMatch(/^Card 1: the back contains/)
    expect(rejected({ cards: [{ front: 'F', back: 'secret'.padEnd(limits.cardSide + 1, 'x') }] }))
      .toBe('Card 1: the back is too long (the limit is 500 characters).')
  })

  test('counts an emoji as one character, like typed input', () => {
    const emojis = '\ud83d\udc4b'.repeat(limits.cardSide)
    expect(emojis.length).toBeGreaterThan(limits.cardSide)
    expect(rejected({ cards: [{ front: emojis, back: 'B' }] })).toBeUndefined()
    expect(rejected({ cards: [{ front: `${emojis}\ud83d\udc4b`, back: 'B' }] })).toMatch(/too long/)
  })
})
