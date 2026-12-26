import { randomUUID } from 'node:crypto'
import type { Kysely, KyselyPlugin, PluginTransformQueryArgs, PluginTransformResultArgs, QueryResult, RootOperationNode, UnknownRow } from 'kysely'
import { InsertQueryNode } from 'kysely'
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

    test('imports a deck with all its cards in file order, even when the clock does not move', async () => {
      await ensureUser(fixture.db, 'owner')
      const group = await repo().createGroup('owner', 'Group')
      const times = [Date.UTC(2026, 0, 1), Date.UTC(2026, 0, 1, 0, 0, 0, 1)]
      const timed = createRepository(fixture.db, () => new Date(times.shift() ?? 0))
      const cards = Array.from({ length: 150 }, (_, index) => ({ front: `Front ${index}`, back: `Back ${index} ${text.back}` }))

      const deck = await timed.importDeck('owner', group.id, 'Imported', cards)
      expect(deck).toEqual({ id: expect.any(String), groupId: group.id, name: 'Imported' })
      expect(await timed.listDecks('owner', group.id)).toEqual([deck])

      const added = await timed.addCard('owner', deck!.id, { front: 'Added later', back: 'x' })
      const stored = (await timed.getDeck('owner', deck!.id))!.cards
      expect(stored.slice(0, 150).map(({ front, back }) => ({ front, back }))).toEqual(cards)
      expect(stored.at(-1)).toEqual(added)
      const stamps = stored.map((card) => card.createdAt)
      expect(new Set(stamps).size).toBe(151)
      expect(stamps.at(-2)).toBe('2026-01-01T00:00:00.000Z')

      const empty = await timed.importDeck('owner', group.id, 'Empty', [])
      expect((await timed.getDeck('owner', empty!.id))?.cards).toEqual([])
    })

    test('does not import into a group that belongs to someone else', async () => {
      const mine = await repo().upsertGoogleUser({ sub: 'mine', email: 'm@example.com', name: 'M' })
      const theirs = await repo().upsertGoogleUser({ sub: 'theirs', email: 't@example.com', name: 'T' })
      const group = await repo().createGroup(theirs, 'Private')

      expect(await repo().importDeck(mine, group.id, 'Intruder', [text])).toBeUndefined()
      expect(await repo().importDeck(mine, randomUUID(), 'Nowhere', [text])).toBeUndefined()
      expect(await repo().listDecks(theirs, group.id)).toEqual([])
      expect(await fixture.db.selectFrom('cards').select('id').execute()).toEqual([])
    })

    test('leaves no deck and no cards behind when an import fails part way', async () => {
      await ensureUser(fixture.db, 'owner')
      const group = await repo().createGroup('owner', 'Group')
      const failing = createRepository(fixture.db.withPlugin(failOnCardInsert(2)), clock)
      const cards = Array.from({ length: 150 }, (_, index) => ({ front: `F${index}`, back: `B${index}` }))

      await expect(failing.importDeck('owner', group.id, 'Doomed', cards)).rejects.toThrow('injected failure')
      expect(await repo().listDecks('owner', group.id)).toEqual([])
      expect(await fixture.db.selectFrom('decks').select('id').execute()).toEqual([])
      expect(await fixture.db.selectFrom('cards').select('id').execute()).toEqual([])
    })
    test('allows 1,000 decks per user across groups, counting both new and imported decks', async () => {
      await ensureUser(fixture.db, 'owner')
      await ensureUser(fixture.db, 'other')
      const first = await repo().createGroup('owner', 'First')
      const second = await repo().createGroup('owner', 'Second')
      const theirs = await repo().createGroup('other', 'Theirs')
      await seedDecks(fixture.db, first.id, 600)
      await seedDecks(fixture.db, second.id, 399)

      const last = (await repo().createDeck('owner', second.id, 'Number 1,000'))!
      expect(last).toBeDefined()
      const full = 'You have reached the maximum of 1,000 decks.'
      await expect(repo().createDeck('owner', first.id, 'One too many')).rejects.toThrow(full)
      await expect(repo().importDeck('owner', first.id, 'One too many', [text])).rejects.toThrow(full)
      expect(await deckCount(fixture.db, first.id, second.id)).toBe(1_000)
      expect(await fixture.db.selectFrom('cards').select('id').execute()).toEqual([])

      expect(await repo().createDeck('other', theirs.id, 'Unaffected')).toBeDefined()
      expect(await repo().createDeck('owner', theirs.id, 'Not my group')).toBeUndefined()
      expect(await repo().deleteDeck('owner', last.id)).toBe(true)
      expect(await repo().importDeck('owner', first.id, 'Freed slot', [text])).toBeDefined()
    })

    test('allows 200 cards per deck, and keeps a deck that is already larger usable', async () => {
      await ensureUser(fixture.db, 'owner')
      await ensureUser(fixture.db, 'other')
      const group = await repo().createGroup('owner', 'Group')
      const deck = (await repo().createDeck('owner', group.id, 'Deck'))!
      await seedCards(fixture.db, deck.id, 199)
      const full = 'This deck already has the maximum of 200 cards.'

      const last = (await repo().addCard('owner', deck.id, text))!
      expect(last).toMatchObject(text)
      await expect(repo().addCard('owner', deck.id, text)).rejects.toThrow(full)
      expect(await repo().addCard('other', deck.id, text)).toBeUndefined()
      expect(await repo().deleteCard('owner', deck.id, last.id)).toBe(true)
      expect(await repo().addCard('owner', deck.id, text)).toBeDefined()

      // Data from before the limits, written directly, is kept.
      await seedCards(fixture.db, deck.id, 50, 'x'.repeat(2_000))
      const oversized = (await repo().getDeck('owner', deck.id))!.cards
      expect(oversized).toHaveLength(250)
      const long = oversized.find((card) => card.front.length === 2_000)!
      expect(await repo().updateCard('owner', deck.id, long.id, text)).toMatchObject(text)
      expect(await repo().deleteCard('owner', deck.id, long.id)).toBe(true)
      await expect(repo().addCard('owner', deck.id, text)).rejects.toThrow(full)

      const many = Array.from({ length: 201 }, () => text)
      await expect(repo().importDeck('owner', group.id, 'Too big', many)).rejects.toThrow(full)
      expect(await repo().listDecks('owner', group.id)).toEqual([deck])
    })

    test('lets only one of several simultaneous requests take the last slot', async () => {
      await ensureUser(fixture.db, 'owner')
      const group = await repo().createGroup('owner', 'Group')
      const deck = (await repo().createDeck('owner', group.id, 'Deck'))!
      await seedDecks(fixture.db, group.id, 998)
      await seedCards(fixture.db, deck.id, 199)
      // Runs the same kind of write on every pooled connection first. A connection new to these tables is slow
      // enough on its first query that the attempts would run one after another and prove nothing.
      await ensureUser(fixture.db, 'warm')
      const warm = await repo().createGroup('warm', 'Warm')
      await Promise.all(Array.from({ length: 8 }, () => repo().createDeck('warm', warm.id, 'Warm')))
      const race = async (attempt: () => Promise<unknown>) =>
        (await Promise.allSettled(Array.from({ length: 8 }, attempt))).filter((result) => result.status === 'fulfilled')

      expect(await race(() => repo().createDeck('owner', group.id, 'Race'))).toHaveLength(1)
      expect(await deckCount(fixture.db, group.id)).toBe(1_000)
      expect(await race(() => repo().addCard('owner', deck.id, text))).toHaveLength(1)
      expect((await repo().getDeck('owner', deck.id))?.cards).toHaveLength(200)
    })
  })
}

// Fills tables directly, which is much faster than going through the repository.
async function seedDecks(db: Kysely<Database>, groupId: string, count: number) {
  await db.insertInto('decks')
    .values(Array.from({ length: count }, () => ({ id: randomUUID(), group_id: groupId, name: 'Seeded' })))
    .execute()
}

async function seedCards(db: Kysely<Database>, deckId: string, count: number, side = 'Seeded') {
  await db.insertInto('cards')
    .values(Array.from({ length: count }, () => ({
      id: randomUUID(), deck_id: deckId, created_at: '2025-01-01T00:00:00.000Z', front: side, back: side,
    })))
    .execute()
}

async function deckCount(db: Kysely<Database>, ...groupIds: string[]) {
  return (await db.selectFrom('decks').select('id').where('group_id', 'in', groupIds).execute()).length
}

// Makes the nth insert into the cards table fail, after earlier batches have already been written.
function failOnCardInsert(nth: number): KyselyPlugin {
  let seen = 0
  return {
    transformQuery({ node }: PluginTransformQueryArgs): RootOperationNode {
      if (InsertQueryNode.is(node) && node.into?.table.identifier.name === 'cards' && ++seen === nth) {
        throw new Error('injected failure')
      }
      return node
    },
    transformResult: async ({ result }: PluginTransformResultArgs): Promise<QueryResult<UnknownRow>> => result,
  }
}
