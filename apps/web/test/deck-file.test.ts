import { describe, expect, test } from 'vitest'
import { deckFileName, readDeckFile } from '../src/deckFile'

describe('deckFileName', () => {
  test('keeps readable names, including non-Latin text', () => {
    expect(deckFileName('Greetings')).toBe('Greetings.flashcards.json')
    expect(deckFileName('Xin ch\u00e0o \u4f60\u597d')).toBe('Xin ch\u00e0o \u4f60\u597d.flashcards.json')
  })

  test('replaces characters file systems reject and trims dots and spaces', () => {
    expect(deckFileName('A/B: "C"?\n*')).toBe('A B C.flashcards.json')
    expect(deckFileName('  ..hidden.. ')).toBe('hidden.flashcards.json')
  })

  test('falls back to "deck" and shortens long names without splitting an emoji', () => {
    expect(deckFileName('///')).toBe('deck.flashcards.json')
    const long = deckFileName('\ud83d\udc4b'.repeat(200))
    expect(long).toBe(`${'\ud83d\udc4b'.repeat(80)}.flashcards.json`)
  })
})

describe('readDeckFile', () => {
  const file = (content: string) => new File([content], 'deck.json', { type: 'application/json' })

  test('returns the parsed object, ignoring a byte order mark', async () => {
    expect(await readDeckFile(file('\ufeff{"name":"Deck"}'))).toEqual({ name: 'Deck' })
  })

  test('refuses text that is not JSON or not an object, before anything is uploaded', async () => {
    await expect(readDeckFile(file('{"name":'))).rejects.toThrow('That file is not valid JSON.')
    await expect(readDeckFile(file('null'))).rejects.toThrow('This is not a Flashcards deck file.')
    await expect(readDeckFile(file('"text"'))).rejects.toThrow('This is not a Flashcards deck file.')
  })

  test('refuses a file over 5 MB without reading it', async () => {
    const huge = { size: 5 * 1024 * 1024 + 1, text: () => Promise.reject(new Error('should not be read')) } as File
    await expect(readDeckFile(huge)).rejects.toThrow('too large')
  })
})
