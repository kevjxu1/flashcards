import { randomUUID } from 'node:crypto'
import type { Card, CardInput, Deck, DeckSummary, Group } from '@flashcards/contracts'
import type { Kysely } from 'kysely'
import { sql } from 'kysely'
import { cardQuotaMessage, deckQuotaMessage, limits, QuotaError } from '../limits.js'
import type { Database } from './database.js'

export type FlashcardRepository = ReturnType<typeof createRepository>

// Keeps each insert well under the parameter limits of SQLite and PostgreSQL (5 parameters per card).
const importBatchSize = 100


export interface GoogleProfile {
  sub: string
  email: string
  name: string
}

export function createRepository(db: Kysely<Database>, now: () => Date = () => new Date()) {
  const ownedGroups = (ownerId: string) =>
    db.selectFrom('deck_groups').select('id').where('owner_id', '=', ownerId)
  const ownedDecks = (ownerId: string) =>
    db.selectFrom('decks').select('id').where('group_id', 'in', ownedGroups(ownerId))
  // Takes the connection so an import can run it inside its transaction.
  const insertDeck = (conn: Kysely<Database>, ownerId: string, groupId: string, name: string) => {
    const id = randomUUID()
    return conn.insertInto('decks').columns(['id', 'group_id', 'name'])
      .expression((eb) => eb.selectFrom('deck_groups')
        .select([eb.val(id).as('id'), 'deck_groups.id as group_id', eb.val(name).as('name')])
        .where('id', '=', groupId).where('owner_id', '=', ownerId))
      .returning(['id', 'group_id as groupId', 'name']).executeTakeFirst()
  }

  // Quotas are counted under a lock, so two requests at the same moment cannot both take the last slot.
  // A write that changes nothing locks the row on both SQLite and PostgreSQL until the transaction ends.
  const insertDeckWithinQuota = async (trx: Kysely<Database>, ownerId: string, groupId: string, name: string) => {
    await trx.updateTable('users').set((eb) => ({ name: eb.ref('name') })).where('id', '=', ownerId).execute()
    const deck = await insertDeck(trx, ownerId, groupId, name)
    if (!deck) return undefined
    const { total } = await trx.selectFrom('decks').select((eb) => eb.fn.countAll().as('total'))
      .where('group_id', 'in', ownedGroups(ownerId)).executeTakeFirstOrThrow()
    if (Number(total) > limits.decksPerUser) throw new QuotaError(deckQuotaMessage)
    return deck
  }

  return {
    async ping(): Promise<void> {
      await sql`select 1`.execute(db)
    },

    // Identity is keyed on Google's stable subject id; email and name are refreshed at each sign-in.
    async upsertGoogleUser(profile: GoogleProfile): Promise<string> {
      const row = await db.insertInto('users')
        .values({
          id: randomUUID(),
          google_sub: profile.sub,
          email: profile.email,
          name: profile.name,
          created_at: now().toISOString(),
        })
        .onConflict((conflict) => conflict.column('google_sub').doUpdateSet({ email: profile.email, name: profile.name }))
        .returning('id').executeTakeFirstOrThrow()
      return row.id
    },

    async getUser(id: string): Promise<{ id: string; email: string; name: string } | undefined> {
      const row = await db.selectFrom('users').select(['id', 'email', 'name']).where('id', '=', id).executeTakeFirst()
      return row && row.email !== null && row.name !== null ? { id: row.id, email: row.email, name: row.name } : undefined
    },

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
      return db.transaction().execute((trx) => insertDeckWithinQuota(trx, ownerId, groupId, name))
    },

    // Saves the deck and every card in one transaction, so a failure part way leaves nothing behind.
    importDeck(ownerId: string, groupId: string, name: string, cards: readonly CardInput[]): Promise<DeckSummary | undefined> {
      // Cards are listed by createdAt, so each needs its own time. The last card gets "now".
      const last = now().getTime()
      return db.transaction().execute(async (trx) => {
        const deck = await insertDeckWithinQuota(trx, ownerId, groupId, name)
        if (!deck) return undefined
        if (cards.length > limits.cardsPerDeck) throw new QuotaError(cardQuotaMessage)
        for (let start = 0; start < cards.length; start += importBatchSize) {
          const rows = cards.slice(start, start + importBatchSize).map(({ front, back }, offset) => ({
            id: randomUUID(),
            deck_id: deck.id,
            created_at: new Date(last - (cards.length - 1 - (start + offset))).toISOString(),
            front,
            back,
          }))
          await trx.insertInto('cards').values(rows).execute()
        }
        return deck
      })
    },

    async getDeck(ownerId: string, deckId: string): Promise<Deck | undefined> {
      const rows = await db.selectFrom('decks').leftJoin('cards', 'cards.deck_id', 'decks.id')
        .select(['decks.id', 'decks.group_id as groupId', 'decks.name', 'cards.id as cardId', 'cards.front', 'cards.back', 'cards.created_at as createdAt'])
        .where('decks.id', '=', deckId).where('decks.group_id', 'in', ownedGroups(ownerId))
        .orderBy('cards.created_at').orderBy('cards.id').execute()
      const first = rows[0]
      if (!first) return undefined
      const { id, groupId, name } = first
      const cards = rows.flatMap(({ cardId, front, back, createdAt }) =>
        cardId === null || front === null || back === null || createdAt === null
          ? [] : [{ id: cardId, front, back, createdAt }],
      )
      return { id, groupId, name, cards }
    },

    async deleteDeck(ownerId: string, deckId: string): Promise<boolean> {
      const deleted = await db.deleteFrom('decks').where('id', '=', deckId)
        .where('group_id', 'in', ownedGroups(ownerId)).returning('id').executeTakeFirst()
      return deleted !== undefined
    },

    addCard(ownerId: string, deckId: string, card: CardInput): Promise<Card | undefined> {
      const id = randomUUID()
      const createdAt = now().toISOString()
      return db.transaction().execute(async (trx) => {
        // Locks the deck for the count, and finds nothing when it is not the caller's.
        const deck = await trx.updateTable('decks').set((eb) => ({ name: eb.ref('name') })).where('id', '=', deckId)
          .where('group_id', 'in', ownedGroups(ownerId)).returning('id').executeTakeFirst()
        if (!deck) return undefined
        const { total } = await trx.selectFrom('cards').select((eb) => eb.fn.countAll().as('total'))
          .where('deck_id', '=', deckId).executeTakeFirstOrThrow()
        if (Number(total) >= limits.cardsPerDeck) throw new QuotaError(cardQuotaMessage)
        return trx.insertInto('cards').values({ id, deck_id: deckId, created_at: createdAt, front: card.front, back: card.back })
          .returning(['id', 'front', 'back', 'created_at as createdAt']).executeTakeFirstOrThrow()
      })
    },

    updateCard(ownerId: string, deckId: string, cardId: string, card: CardInput): Promise<Card | undefined> {
      return db.updateTable('cards').set(card).where('id', '=', cardId).where('deck_id', '=', deckId)
        .where('deck_id', 'in', ownedDecks(ownerId)).returning(['id', 'front', 'back', 'created_at as createdAt'])
        .executeTakeFirst()
    },

    async deleteCard(ownerId: string, deckId: string, cardId: string): Promise<boolean> {
      const deleted = await db.deleteFrom('cards').where('id', '=', cardId).where('deck_id', '=', deckId)
        .where('deck_id', 'in', ownedDecks(ownerId)).returning('id').executeTakeFirst()
      return deleted !== undefined
    },
  }
}
