export const limits = {
  name: 120,
  cardSide: 500,
  cardsPerDeck: 200,
  decksPerUser: 1_000,
  importBytes: 5 * 1024 * 1024,
} as const

// Thrown inside a transaction, so whatever it had written is undone. The message is shown to the user.
export class QuotaError extends Error {
  readonly statusCode = 409
}

export const deckQuotaMessage = `You have reached the maximum of ${limits.decksPerUser.toLocaleString('en-US')} decks.`
export const cardQuotaMessage = `This deck already has the maximum of ${limits.cardsPerDeck} cards.`
