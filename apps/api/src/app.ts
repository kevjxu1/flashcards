import { randomUUID } from 'node:crypto'
import type { Writable } from 'node:stream'
import type { CardInput, NameInput } from '@flashcards/contracts'
import type { FastifyReply, FastifyRequest } from 'fastify'
import Fastify from 'fastify'
import type { FlashcardRepository } from './data/repository.js'

const loopbackHost = /^(?:localhost|127\.0\.0\.1)(?::[0-9]{1,5})?$/i
const idSchema = { type: 'string', pattern: '^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$' }
const textSchema = (maxLength: number) => ({ type: 'string', maxLength, pattern: '\\S', not: { pattern: '\\u0000' } })
const objectSchema = (properties: Record<string, object>) => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
})
const nameBody = objectSchema({ name: textSchema(120) })
const cardBody = objectSchema({ front: textSchema(10_000), back: textSchema(10_000) })
const groupParams = objectSchema({ groupId: idSchema })
const deckParams = objectSchema({ deckId: idSchema })
const cardParams = objectSchema({ deckId: idSchema, cardId: idSchema })

interface AppOptions {
  ownerId: string
  allowedOrigins?: readonly string[]
  logger?: { stream: Writable }
}

const notFound = (reply: FastifyReply) => reply.code(404).send({ error: 'Not found.' })

export function createApp(repo: FlashcardRepository, { ownerId, allowedOrigins = [], logger }: AppOptions) {
  const fastify = Fastify({
    logger: logger ? {
      stream: logger.stream,
      serializers: {
        // Log the route template instead of the raw URL, which may contain query-string secrets.
        req: (request: FastifyRequest) => ({
          method: request.method,
          route: request.routeOptions.url ?? 'unmatched',
        }),
      },
    } : false,
    genReqId: () => randomUUID(),
    requestIdHeader: false,
    bodyLimit: 256 * 1024,
    ajv: { customOptions: { coerceTypes: false, removeAdditional: false } },
  })

  fastify.addHook('onRequest', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    const { host, origin } = request.headers
    if (!host || !loopbackHost.test(host) || (origin && !allowedOrigins.includes(origin))) {
      return reply.code(403).send({ error: 'This demo is only available on localhost.' })
    }
  })
  fastify.setNotFoundHandler((_request, reply) => notFound(reply))
  fastify.setErrorHandler((error, request, reply) => {
    const status = error && typeof error === 'object' && 'statusCode' in error ? error.statusCode : undefined
    if (typeof status === 'number' && status >= 400 && status < 500) {
      const message = status === 413 ? 'Request is too large.'
        : status === 415 ? 'Unsupported request content type.'
          : 'Invalid request.'
      return reply.code(status).send({ error: message })
    }
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
    request.log.error({ code: typeof code === 'string' && /^[A-Z0-9_]+$/.test(code) ? code : undefined }, 'request failed')
    return reply.code(500).send({ error: 'Unable to complete the request.' })
  })

  fastify.get('/api/health', async () => ({ status: 'ok' }))
  fastify.get('/api/groups', async () => repo.listGroups(ownerId))
  fastify.post<{ Body: NameInput }>('/api/groups', { schema: { body: nameBody } }, async (request, reply) => {
    const group = await repo.createGroup(ownerId, request.body.name.trim())
    return reply.code(201).send(group)
  })
  fastify.get<{ Params: { groupId: string } }>('/api/groups/:groupId/decks',
    { schema: { params: groupParams } }, async (request, reply) =>
      await repo.listDecks(ownerId, request.params.groupId) ?? notFound(reply),
  )
  fastify.post<{ Params: { groupId: string }; Body: NameInput }>('/api/groups/:groupId/decks',
    { schema: { params: groupParams, body: nameBody } }, async (request, reply) => {
      const deck = await repo.createDeck(ownerId, request.params.groupId, request.body.name.trim())
      return deck ? reply.code(201).send(deck) : notFound(reply)
    },
  )
  fastify.get<{ Params: { deckId: string } }>('/api/decks/:deckId',
    { schema: { params: deckParams } }, async (request, reply) =>
      await repo.getDeck(ownerId, request.params.deckId) ?? notFound(reply),
  )
  fastify.delete<{ Params: { deckId: string } }>('/api/decks/:deckId',
    { schema: { params: deckParams } }, async (request, reply) =>
      await repo.deleteDeck(ownerId, request.params.deckId) ? reply.code(204).send() : notFound(reply),
  )
  fastify.post<{ Params: { deckId: string }; Body: CardInput }>('/api/decks/:deckId/cards',
    { schema: { params: deckParams, body: cardBody } }, async (request, reply) => {
      const card = await repo.addCard(ownerId, request.params.deckId, request.body)
      return card ? reply.code(201).send(card) : notFound(reply)
    },
  )
  fastify.put<{ Params: { deckId: string; cardId: string }; Body: CardInput }>('/api/decks/:deckId/cards/:cardId',
    { schema: { params: cardParams, body: cardBody } }, async ({ params, body }, reply) =>
      await repo.updateCard(ownerId, params.deckId, params.cardId, body) ?? notFound(reply),
  )
  fastify.delete<{ Params: { deckId: string; cardId: string } }>('/api/decks/:deckId/cards/:cardId',
    { schema: { params: cardParams } }, async ({ params }, reply) =>
      await repo.deleteCard(ownerId, params.deckId, params.cardId) ? reply.code(204).send() : notFound(reply),
  )

  return fastify
}
