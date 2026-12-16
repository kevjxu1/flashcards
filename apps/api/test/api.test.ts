import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Writable } from 'node:stream'
import type { Card, Deck, DeckSummary, Group } from '@flashcards/contracts'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { createApp } from '../src/app.js'
import { ensureUser, migrateDatabase } from '../src/data/database.js'
import { createRepository } from '../src/data/repository.js'
import { openSqlite } from '../src/data/sqlite.js'

const ownerId = 'local-demo'
const browserOrigin = 'http://127.0.0.1:5173'
const cardText = { front: 'Xin ch\u00e0o\n  Hello', back: 'A greeting\n\ud83d\udc4b' }

// Each call returns a later millisecond, so creation order is deterministic.
let tick = 0
const clock = () => new Date(Date.UTC(2026, 0, 1, 0, 0, 0, tick++))

async function openFixture(path: string) {
  const db = await openSqlite(path)
  try {
    await migrateDatabase(db)
    await ensureUser(db, ownerId)
    const repo = createRepository(db, clock)
    const app = createApp(repo, { mode: 'debug', ownerId, allowedOrigins: [browserOrigin] })
    app.addHook('onClose', () => db.destroy())
    return { db, repo, app }
  } catch (error) {
    await db.destroy()
    throw error
  }
}

let directory: string
let dbPath: string
let fixture: Awaited<ReturnType<typeof openFixture>> | undefined

beforeEach(async () => {
  tick = 0
  directory = await mkdtemp(join(tmpdir(), 'flashcards-api-'))
  dbPath = join(directory, 'test.sqlite')
  fixture = await openFixture(dbPath)
})

afterEach(async () => {
  try {
    await fixture?.app.close()
  } finally {
    fixture = undefined
    await rm(directory, { recursive: true, force: true })
  }
})

function getFixture() {
  if (!fixture) throw new Error('Database fixture is not open.')
  return fixture
}

async function createDeckThroughApi() {
  const { app } = getFixture()
  const groupResponse = await app.inject({ method: 'POST', url: '/api/groups', payload: { name: ' Vietnamese ' } })
  expect(groupResponse.statusCode).toBe(201)
  const group = groupResponse.json<Group>()
  expect(group.name).toBe('Vietnamese')
  const listUrl = `/api/groups/${group.id}/decks`
  const deckResponse = await app.inject({ method: 'POST', url: listUrl, payload: { name: 'Greetings' } })
  expect(deckResponse.statusCode).toBe(201)
  return { group, listUrl, deck: deckResponse.json<DeckSummary>() }
}

test('lists cards by creation time, keeps createdAt on edit, persists on reopen, and cascades deck deletion', async () => {
  const { app } = getFixture()
  const { group, listUrl, deck } = await createDeckThroughApi()
  const deckUrl = `/api/decks/${deck.id}`
  const cardsUrl = `${deckUrl}/cards`
  expect((await app.inject('/api/groups')).json()).toEqual([group])
  expect((await app.inject(listUrl)).json()).toEqual([deck])
  expect((await app.inject(deckUrl)).json()).toEqual({ ...deck, cards: [] })

  const first = await app.inject({ method: 'POST', url: cardsUrl, payload: cardText })
  const second = await app.inject({ method: 'POST', url: cardsUrl, payload: { front: 'Two', back: 'Second' } })
  const third = await app.inject({ method: 'POST', url: cardsUrl, payload: { front: 'Three', back: 'Third' } })
  expect([first.statusCode, second.statusCode, third.statusCode]).toEqual([201, 201, 201])
  expect(first.json()).toMatchObject(cardText)

  const firstCard = first.json<Card>()
  expect(firstCard.createdAt).toBe('2026-01-01T00:00:00.000Z')
  const edit = { ...cardText, back: `${cardText.back}\nEdited` }
  const edited = { id: firstCard.id, createdAt: firstCard.createdAt, ...edit }
  const updated = await app.inject({ method: 'PUT', url: `${cardsUrl}/${firstCard.id}`, payload: edit })
  expect(updated.statusCode).toBe(200)
  expect(updated.json()).toEqual(edited)
  expect((await app.inject(deckUrl)).json<Deck>().cards).toEqual([edited, second.json(), third.json()])
  const remove = await app.inject({ method: 'DELETE', url: `${cardsUrl}/${second.json<Card>().id}` })
  expect(remove.statusCode).toBe(204)

  await app.close()
  fixture = await openFixture(dbPath)
  const reopened = fixture.app
  expect((await reopened.inject(deckUrl)).json()).toEqual({ ...deck, cards: [edited, third.json()] })
  expect((await reopened.inject({ method: 'DELETE', url: deckUrl })).statusCode).toBe(204)
  expect((await reopened.inject(deckUrl)).statusCode).toBe(404)
  expect((await reopened.inject(listUrl)).json()).toEqual([])
  expect(await fixture.db.selectFrom('cards').select('id').where('deck_id', '=', deck.id).execute()).toEqual([])
})

test('orders cards by createdAt, not insertion order, and breaks ties by id', async () => {
  const { db } = getFixture()
  const { deck } = await createDeckThroughApi()
  const stamps = ['2026-03-01T00:00:03.000Z', '2026-03-01T00:00:01.000Z', '2026-03-01T00:00:02.000Z', '2026-03-01T00:00:02.000Z']
  const queue = [...stamps]
  const timed = createRepository(db, () => new Date(queue.shift() ?? ''))
  for (const front of ['Third', 'First', 'SecondA', 'SecondB']) {
    expect(await timed.addCard(ownerId, deck.id, { front, back: front })).toBeDefined()
  }

  const cards = (await timed.getDeck(ownerId, deck.id))?.cards ?? []
  expect(cards.map((card) => card.createdAt)).toEqual([...stamps].sort())
  expect(cards[0]?.front).toBe('First')
  expect(cards[3]?.front).toBe('Third')
  const tied = cards.slice(1, 3).map((card) => card.id)
  expect(tied).toEqual([...tied].sort())
})

test('does not expose or mutate groups, decks, or cards belonging to another owner', async () => {
  const { db, repo, app } = getFixture()
  const other = 'other-user'
  await ensureUser(db, other)
  const group = await repo.createGroup(other, 'Private group')
  const deck = (await repo.createDeck(other, group.id, 'Private deck'))!
  const card = (await repo.addCard(other, deck.id, cardText))!
  const deckUrl = `/api/decks/${deck.id}`
  const listUrl = `/api/groups/${group.id}/decks`
  const cardUrl = `${deckUrl}/cards/${card.id}`
  const mine = await createDeckThroughApi()

  expect((await app.inject('/api/groups')).json()).toEqual([mine.group])
  expect((await app.inject(listUrl)).statusCode).toBe(404)
  expect((await app.inject({ method: 'POST', url: listUrl, payload: { name: 'Not my group' } })).statusCode).toBe(404)
  expect((await app.inject(deckUrl)).statusCode).toBe(404)
  expect((await app.inject({ method: 'DELETE', url: deckUrl })).statusCode).toBe(404)
  expect((await app.inject({ method: 'POST', url: `${deckUrl}/cards`, payload: cardText })).statusCode).toBe(404)
  expect((await app.inject({ method: 'PUT', url: cardUrl, payload: { front: 'Other', back: 'Content' } })).statusCode).toBe(404)
  expect((await app.inject({ method: 'DELETE', url: cardUrl })).statusCode).toBe(404)
  expect((await app.inject({ method: 'DELETE', url: `/api/decks/${mine.deck.id}/cards/${card.id}` })).statusCode).toBe(404)
  expect(await repo.getDeck(other, deck.id)).toEqual({ ...deck, cards: [card] })
})

test('rejects malformed input, client-selected identity and non-local browser access', async () => {
  const { app } = getFixture()
  const { deck } = await createDeckThroughApi()
  for (const payload of [{ name: ' \n ' }, { name: 123 }, { name: 'Valid', ownerId: 'other-user' }]) {
    const response = await app.inject({ method: 'POST', url: '/api/groups', payload })
    expect(response.statusCode).toBe(400)
  }
  const url = `/api/decks/${deck.id}/cards`
  for (const payload of [{ front: 'Only front' }, { front: '\t ', back: 'Back' }, { front: 'A\u0000B', back: 'Back' }]) {
    const response = await app.inject({ method: 'POST', url, payload })
    expect(response.statusCode).toBe(400)
  }
  expect((await app.inject('/api/decks/not-an-id')).statusCode).toBe(400)
  expect((await app.inject(`/api/decks/${randomUUID()}`)).statusCode).toBe(404)

  const input = { method: 'POST', url: '/api/groups', payload: { name: 'Local' } } as const
  expect((await app.inject({ ...input, headers: { host: 'outside.example' } })).statusCode).toBe(403)
  expect((await app.inject({ ...input, headers: { origin: 'https://outside.example' } })).statusCode).toBe(403)
  expect((await app.inject({ ...input, headers: { origin: browserOrigin } })).statusCode).toBe(201)
})

test('reports the debug environment and readiness, and has no Google sign-in routes', async () => {
  const { app } = getFixture()
  expect((await app.inject('/api/auth/me')).json()).toEqual({
    environment: 'debug', user: { name: 'Local demo', email: '' },
  })
  expect((await app.inject('/api/ready')).json()).toEqual({ status: 'ready' })
  expect((await app.inject('/api/auth/google/login')).statusCode).toBe(404)
})

test('uses standard Fastify request logs without raw URLs, tokens or card content', async () => {
  const { repo } = getFixture()
  const { deck } = await createDeckThroughApi()
  const chunks: string[] = []
  const stream = new Writable({
    write(chunk: Buffer, _encoding, done) {
      chunks.push(chunk.toString())
      done()
    },
  })
  const app = createApp(repo, { mode: 'debug', ownerId, allowedOrigins: [], logger: { stream } })
  try {
    const response = await app.inject({
      method: 'POST',
      url: `/api/decks/${deck.id}/cards?token=querySecret`,
      headers: { authorization: 'Bearer headerSecret', 'request-id': 'suppliedSecret' },
      payload: { front: 'cardSecret', back: 'otherSecret' },
    })
    expect(response.statusCode).toBe(201)
    await app.inject('/api/unknown-path?token=anotherSecret')
  } finally {
    await app.close()
  }

  const logs = chunks.join('')
  expect(logs).not.toMatch(/Secret|unknown-path/)
  const events = logs.trim().split('\n').map((line) => JSON.parse(line))
  const named = (message: string) => events.filter((event) => event.msg === message)
  const [created, missing] = named('incoming request')
  expect(created).toMatchObject({
    reqId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    req: { method: 'POST', route: '/api/decks/:deckId/cards' },
  })
  expect(missing.req).toEqual({ method: 'GET', route: 'unmatched' })
  expect(named('request completed')).toMatchObject([
    { reqId: created.reqId, res: { statusCode: 201 }, responseTime: expect.any(Number) },
    { reqId: missing.reqId, res: { statusCode: 404 }, responseTime: expect.any(Number) },
  ])
})
