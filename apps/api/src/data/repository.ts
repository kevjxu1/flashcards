import { randomUUID } from 'node:crypto'
import type { Card, CardInput, Deck, DeckSummary, Group } from '@flashcards/contracts'
import type { Kysely } from 'kysely'
import type { Database } from './database.js'

export type FlashcardRepository = ReturnType<typeof createRepository>

export function createRepository(db: Kysely<Database>) {
  const ownedGroups = (ownerId: string) =>
    db.selectFrom('deck_groups').select('id').where('owner_id', '=', ownerId)
  const ownedDecks = (ownerId: string) =>
    db.selectFrom('decks').select('id').where('group_id', 'in', ownedGroups(ownerId))

  return {
    listGroups(ownerId: string): Promise<Group[]> {
      return db.selectFrom('deck_groups').select(['id', 'name']).where('owner_id', '=', ownerId)
        .orderBy('name').orderBy('id').execute()
    },

    createGroup(ownerId: string, name: string): Promise<Group> {
      return db.insertInto('deck_groups').values({ id: randomUUID(), owner_id: ownerId, name })
        .returning(['id', 'name']).executeTakeFirstOrThrow()
    },

    async listDecks(ownerId: string, groupId: string): Promise<DeckSummary[] | undefined> {
      const rows = await db.selectFrom('deck_groups').leftJoin('decks', 'decks.group_id', 'deck_groups.id')
        .select(['decks.id', 'decks.name']).where('deck_groups.id', '=', groupId)
        .where('deck_groups.owner_id', '=', ownerId).orderBy('decks.name').orderBy('decks.id').execute()
      if (!rows.length) return undefined
      return rows.flatMap(({ id, name }) => id === null || name === null ? [] : [{ id, name, groupId }])
    },

    createDeck(ownerId: string, groupId: string, name: string): Promise<DeckSummary | undefined> {
      const id = randomUUID()
      return db.insertInto('decks').columns(['id', 'group_id', 'name'])
        .expression((eb) => eb.selectFrom('deck_groups')
          .select([eb.val(id).as('id'), 'deck_groups.id as group_id', eb.val(name).as('name')])
          .where('id', '=', groupId).where('owner_id', '=', ownerId))
        .returning(['id', 'group_id as groupId', 'name']).executeTakeFirst()
    },

    async getDeck(ownerId: string, deckId: string): Promise<Deck | undefined> {
      const rows = await db.selectFrom('decks').leftJoin('cards', 'cards.deck_id', 'decks.id')
        .select(['decks.id', 'decks.group_id as groupId', 'decks.name', 'cards.id as cardId', 'cards.front', 'cards.back'])
        .where('decks.id', '=', deckId).where('decks.group_id', 'in', ownedGroups(ownerId))
        .orderBy('cards.position').execute()
      const first = rows[0]
      if (!first) return undefined
      const { id, groupId, name } = first
      const cards = rows.flatMap(({ cardId, front, back }) =>
        cardId === null || front === null || back === null ? [] : [{ id: cardId, front, back }],
      )
      return { id, groupId, name, cards }
    },

    async deleteDeck(ownerId: string, deckId: string): Promise<boolean> {
      const deleted = await db.deleteFrom('decks').where('id', '=', deckId)
        .where('group_id', 'in', ownedGroups(ownerId)).returning('id').executeTakeFirst()
      return deleted !== undefined
    },

    addCard(ownerId: string, deckId: string, card: CardInput): Promise<Card | undefined> {
      return db.transaction().execute(async (transaction) => {
        // Reserve the next position with a write, so concurrent inserts cannot pick the same slot.
        const deck = await transaction.updateTable('decks')
          .set((eb) => ({ next_card_position: eb('next_card_position', '+', 1) }))
          .where('id', '=', deckId).where('group_id', 'in', ownedGroups(ownerId))
          .returning('next_card_position').executeTakeFirst()
        if (!deck) return undefined
        return transaction.insertInto('cards')
          .values({ ...card, id: randomUUID(), deck_id: deckId, position: deck.next_card_position })
          .returning(['id', 'front', 'back']).executeTakeFirstOrThrow()
      })
    },

    updateCard(ownerId: string, deckId: string, cardId: string, card: CardInput): Promise<Card | undefined> {
      return db.updateTable('cards').set(card).where('id', '=', cardId).where('deck_id', '=', deckId)
        .where('deck_id', 'in', ownedDecks(ownerId)).returning(['id', 'front', 'back']).executeTakeFirst()
    },

    async deleteCard(ownerId: string, deckId: string, cardId: string): Promise<boolean> {
      const deleted = await db.deleteFrom('cards').where('id', '=', cardId).where('deck_id', '=', deckId)
        .where('deck_id', 'in', ownedDecks(ownerId)).returning('id').executeTakeFirst()
      return deleted !== undefined
    },
  }
}
