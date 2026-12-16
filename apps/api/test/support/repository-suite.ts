import { randomUUID } from 'node:crypto'
import type { Kysely } from 'kysely'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import type { Database } from '../../src/data/database.js'
import { ensureUser, migrateDatabase } from '../../src/data/database.js'
import { createRepository } from '../../src/data/repository.js'

export interface RepositoryFixture {
  db: Kysely<Database>
  close(): Promise<void>
}

const text = { front: 'Xin ch\u00e0o\n  Hello', back: 'A greeting\n\ud83d\udc4b' }

// The same behavior must hold on every supported database, so this suite runs once per database.
export function describeRepository(name: string, open: () => Promise<RepositoryFixture>) {
  describe(name, () => {
    let fixture: RepositoryFixture
    let tick = 0
    const clock = () => new Date(Date.UTC(2026, 0, 1, 0, 0, 0, tick++))
    const repo = () => createRepository(fixture.db, clock)

    beforeEach(async () => {
      tick = 0
      fixture = await open()
      await migrateDatabase(fixture.db)
    })
    afterEach(async () => {
      await fixture.close()
    })

    test('responds to a ping and applies migrations again safely', async () => {
      await repo().ping()
      await migrateDatabase(fixture.db)
    })

    test('creates a user per Google subject and refreshes the profile on later sign-ins', async () => {
      const first = await repo().upsertGoogleUser({ sub: 'sub-1', email: 'a@example.com', name: 'A' })
      const again = await repo().upsertGoogleUser({ sub: 'sub-1', email: 'new@example.com', name: 'New' })
      const other = await repo().upsertGoogleUser({ sub: 'sub-2', email: 'b@example.com', name: 'B' })
      expect(again).toBe(first)
      expect(other).not.toBe(first)
      expect(await repo().getUser(first)).toEqual({ id: first, email: 'new@example.com', name: 'New' })
      expect(await repo().getUser(randomUUID())).toBeUndefined()
    })

    test('keeps groups, decks, and cards private to their owner', async () => {
      const mine = await repo().upsertGoogleUser({ sub: 'mine', email: 'm@example.com', name: 'M' })
      const theirs = await repo().upsertGoogleUser({ sub: 'theirs', email: 't@example.com', name: 'T' })
      const group = await repo().createGroup(theirs, 'Private')
      const deck = (await repo().createDeck(theirs, group.id, 'Deck'))!
      const card = (await repo().addCard(theirs, deck.id, text))!

      expect(await repo().listGroups(mine)).toEqual([])
      expect(await repo().listDecks(mine, group.id)).toBeUndefined()
      expect(await repo().createDeck(mine, group.id, 'Intruder')).toBeUndefined()
      expect(await repo().getDeck(mine, deck.id)).toBeUndefined()
      expect(await repo().addCard(mine, deck.id, text)).toBeUndefined()
      expect(await repo().updateCard(mine, deck.id, card.id, text)).toBeUndefined()
      expect(await repo().deleteCard(mine, deck.id, card.id)).toBe(false)
      expect(await repo().deleteDeck(mine, deck.id)).toBe(false)
      expect(await repo().getDeck(theirs, deck.id)).toEqual({ ...deck, cards: [card] })
    })

    test('lists cards by createdAt then id, keeps createdAt on edit, and removes cards with their deck', async () => {
      await ensureUser(fixture.db, 'owner')
      const group = await repo().createGroup('owner', 'Group')
      const deck = (await repo().createDeck('owner', group.id, 'Deck'))!
      const stamps = ['2026-03-01T00:00:03.000Z', '2026-03-01T00:00:01.000Z', '2026-03-01T00:00:02.000Z', '2026-03-01T00:00:02.000Z']
      const queue = [...stamps]
      const timed = createRepository(fixture.db, () => new Date(queue.shift() ?? ''))
      for (const front of ['Third', 'First', 'SecondA', 'SecondB']) {
        expect(await timed.addCard('owner', deck.id, { front, back: front })).toBeDefined()
      }

      const cards = (await timed.getDeck('owner', deck.id))?.cards ?? []
      expect(cards.map((card) => card.createdAt)).toEqual([...stamps].sort())
      expect(cards[0]?.front).toBe('First')
      expect(cards[3]?.front).toBe('Third')
      const tied = cards.slice(1, 3).map((card) => card.id)
      expect(tied).toEqual([...tied].sort())

      const first = cards[0]!
      const edited = await timed.updateCard('owner', deck.id, first.id, text)
      expect(edited).toEqual({ id: first.id, createdAt: first.createdAt, ...text })
      expect(await timed.getDeck('owner', deck.id)).toMatchObject({ cards: expect.arrayContaining([edited]) })

      expect(await timed.deleteDeck('owner', deck.id)).toBe(true)
      expect(await timed.getDeck('owner', deck.id)).toBeUndefined()
      expect(await fixture.db.selectFrom('cards').select('id').where('deck_id', '=', deck.id).execute()).toEqual([])
    })
  })
}
