// Matches the server's limit, so an oversized file is refused before it is uploaded.
const maxFileBytes = 5 * 1024 * 1024
const maxNameLength = 80

// Characters that file systems reject (and control characters), which a deck name may contain.
const unsafeCharacters = /[\\/:*?"<>|\p{Cc}]/gu

export function deckFileName(deckName: string) {
  const cleaned = deckName.replace(unsafeCharacters, ' ').replace(/\s+/g, ' ').trim()
  const shortened = [...cleaned].slice(0, maxNameLength).join('').replace(/^[.\s]+|[.\s]+$/g, '')
  return `${shortened || 'deck'}.flashcards.json`
}

// Parses the chosen file. The server does the real validation; this only catches what it cannot be sent.
export async function readDeckFile(file: File): Promise<object> {
  if (file.size > maxFileBytes) throw new Error('That file is too large to import. The limit is 5 MB.')
  let value: unknown
  try {
    value = JSON.parse(await file.text())
  } catch {
    throw new Error('That file is not valid JSON.')
  }
  if (typeof value !== 'object' || value === null) throw new Error('This is not a Flashcards deck file.')
  return value
}

export function saveFile(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = fileName
  document.body.append(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000)
}
