import { randomUUID } from 'node:crypto'
import type { Writable } from 'node:stream'
import cookie from '@fastify/cookie'
import helmet from '@fastify/helmet'
import rateLimit from '@fastify/rate-limit'
import fastifyStatic from '@fastify/static'
import type { CardInput, NameInput, SessionInfo } from '@flashcards/contracts'
import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import Fastify from 'fastify'
import type { GoogleAuth } from './auth/google.js'
import { endSession, holdLogin, readSession, safeReturnTo, startSession, takeLogin } from './auth/session.js'
import type { HostedConfig } from './config.js'
import type { FlashcardRepository } from './data/repository.js'
import { parseDeckFile, toDeckFile } from './deckFile.js'
import { limits, QuotaError } from './limits.js'

declare module 'fastify' {
  interface FastifyRequest {
    ownerId: string
  }
  interface FastifyContextConfig {
    public?: boolean
  }
}

const loopbackHost = /^(?:localhost|127\.0\.0\.1)(?::[0-9]{1,5})?$/i
const idSchema = { type: 'string', pattern: '^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$' }
const textSchema = (maxLength: number) => ({ type: 'string', maxLength, pattern: '\\S', not: { pattern: '\\u0000' } })
const objectSchema = (properties: Record<string, object>) => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
})
const nameBody = objectSchema({ name: textSchema(limits.name) })
const cardBody = objectSchema({ front: textSchema(limits.cardSide), back: textSchema(limits.cardSide) })
const groupParams = objectSchema({ groupId: idSchema })
const deckParams = objectSchema({ deckId: idSchema })
const cardParams = objectSchema({ deckId: idSchema, cardId: idSchema })

interface CommonOptions {
  logger?: { stream: Writable }
}

export interface DebugAppOptions extends CommonOptions {
  mode: 'debug'
  ownerId: string
  allowedOrigins: readonly string[]
}

export interface HostedAppOptions extends CommonOptions {
  mode: 'ppe' | 'production'
  config: HostedConfig
  google: GoogleAuth
  rateLimit?: { max: number; timeWindow: string }
}

export type AppOptions = DebugAppOptions | HostedAppOptions

const probes = new Set(['/api/health', '/api/ready'])
const safeMethods = new Set(['GET', 'HEAD', 'OPTIONS'])
const publicRoute = { public: true }
const authRateLimit = { max: 20, timeWindow: '1 minute' }
// Each import can write a whole deck, so it is limited much more tightly than ordinary requests.
const importRateLimit = { max: 10, timeWindow: '1 minute' }

const notFound = (reply: FastifyReply) => reply.code(404).send({ error: 'Not found.' })
const pathOf = (request: FastifyRequest) => request.url.split('?', 1)[0] ?? ''

export function createApp(repo: FlashcardRepository, options: AppOptions) {
  const hosted = options.mode === 'debug' ? undefined : options
  const allowedOrigins = options.mode === 'debug' ? options.allowedOrigins : [options.config.publicBaseUrl]
  const publicHost = options.mode === 'debug' ? undefined : new URL(options.config.publicBaseUrl).host.toLowerCase()
  const isAllowedHost = (host: string) => publicHost ? host.toLowerCase() === publicHost : loopbackHost.test(host)
  const resolveOwner = async (request: FastifyRequest) => {
    if (options.mode === 'debug') return options.ownerId
    // A signed session for a user that no longer exists (for example after a database reset) is not signed in.
    const userId = readSession(request)
    return userId && await repo.getUser(userId) ? userId : undefined
  }

  const fastify = Fastify({
    logger: options.logger ? {
      stream: options.logger.stream,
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
    trustProxy: hosted?.config.trustProxy ?? false,
    ajv: { customOptions: { coerceTypes: false, removeAdditional: false } },
  })

  fastify.decorateRequest('ownerId', '')

  // Platform probes call with the instance address as the host, so they skip the host and origin rules.
  fastify.addHook('onRequest', async (request, reply) => {
    const path = pathOf(request)
    if (path.startsWith('/api/')) reply.header('Cache-Control', 'no-store')
    if (probes.has(path)) return
    const { host, origin } = request.headers
    const originRejected = origin
      ? !allowedOrigins.includes(origin)
      : hosted !== undefined && !safeMethods.has(request.method)
    if (!host || !isAllowedHost(host) || originRejected) {
      return reply.code(403).send({ error: 'Request not allowed.' })
    }
  })

  // Runs after the route-level rate limit, so signed-out callers are counted too.
  fastify.addHook('preValidation', async (request, reply) => {
    if (!pathOf(request).startsWith('/api/') || request.routeOptions.config?.public) return
    const ownerId = await resolveOwner(request)
    if (!ownerId) return reply.code(401).send({ error: 'Sign in required.' })
    request.ownerId = ownerId
  })

  if (hosted) {
    const { config } = hosted
    fastify.register(helmet, {
      contentSecurityPolicy: { directives: { 'upgrade-insecure-requests': config.secureCookies ? [] : null } },
      strictTransportSecurity: config.secureCookies,
    })
    fastify.register(cookie, { secret: config.cookieSecrets })
    fastify.register(rateLimit, hosted.rateLimit ?? { max: 300, timeWindow: '1 minute' })
    fastify.register(fastifyStatic, {
      root: config.staticDir,
      cacheControl: false,
      setHeaders: (reply, filePath) => {
        reply.header(
          'Cache-Control',
          /[\\/]assets[\\/]/.test(filePath) ? 'public, max-age=31536000, immutable' : 'no-cache',
        )
      },
    })
  }

  fastify.setNotFoundHandler((request, reply) => {
    if (hosted && safeMethods.has(request.method) && !pathOf(request).startsWith('/api/')) {
      return reply.code(200).header('Cache-Control', 'no-cache').sendFile('index.html')
    }
    return notFound(reply)
  })
  fastify.setErrorHandler((error, request, reply) => {
    if (error instanceof QuotaError) return reply.code(error.statusCode).send({ error: error.message })
    const tooLong = longCardSideMessage(error)
    if (tooLong) return reply.code(400).send({ error: tooLong })
    const status = error && typeof error === 'object' && 'statusCode' in error ? error.statusCode : undefined
    if (typeof status === 'number' && status >= 400 && status < 500) {
      const message = status === 413 ? 'Request is too large.'
        : status === 415 ? 'Unsupported request content type.'
          : status === 429 ? 'Too many requests.'
            : 'Invalid request.'
      return reply.code(status).send({ error: message })
    }
    request.log.error({ code: errorCode(error) }, 'request failed')
    return reply.code(500).send({ error: 'Unable to complete the request.' })
  })

  // Routes are defined once the plugins above have loaded; rate limiting only reaches routes defined after it.
  fastify.after(() => defineRoutes(fastify, repo, hosted, resolveOwner))

  return fastify
}

function defineRoutes(
  fastify: FastifyInstance,
  repo: FlashcardRepository,
  hosted: HostedAppOptions | undefined,
  resolveOwner: (request: FastifyRequest) => Promise<string | undefined>,
) {
  fastify.get('/api/health', { config: { ...publicRoute, rateLimit: false } }, async () => ({ status: 'ok' }))
  fastify.get('/api/ready', { config: { ...publicRoute, rateLimit: false } }, async (_request, reply) => {
    try {
      await repo.ping()
      return { status: 'ready' }
    } catch {
      return reply.code(503).send({ status: 'unavailable' })
    }
  })

  fastify.get('/api/auth/me', { config: publicRoute }, async (request, reply): Promise<SessionInfo> => {
    if (!hosted) return { environment: 'debug', user: { name: 'Local demo', email: '' } }
    const userId = readSession(request)
    const user = userId ? await repo.getUser(userId) : undefined
    if (userId && !user) endSession(reply, hosted.config.secureCookies)
    return { environment: hosted.mode, user: user ? { name: user.name, email: user.email } : null }
  })

  if (hosted) {
    const { config, google } = hosted
    const secure = config.secureCookies

    fastify.get<{ Querystring: { returnTo?: string } }>('/api/auth/google/login', {
      config: { ...publicRoute, rateLimit: authRateLimit },
      schema: { querystring: { type: 'object', properties: { returnTo: { type: 'string' } }, additionalProperties: false } },
    }, async (request, reply) => {
      try {
        const { url, challenge } = await google.start()
        holdLogin(reply, { ...challenge, returnTo: safeReturnTo(request.query.returnTo) }, secure)
        return reply.redirect(url)
      } catch (error) {
        request.log.warn({ code: errorCode(error) }, 'sign-in could not start')
        return reply.redirect('/?error=sign_in_failed')
      }
    })

    fastify.get('/api/auth/google/callback', {
      config: { ...publicRoute, rateLimit: authRateLimit },
    }, async (request, reply) => {
      const pending = takeLogin(request, reply, secure)
      if (!pending) return reply.redirect('/?error=sign_in_failed')
      try {
        const identity = await google.finish(new URL(request.url, config.publicBaseUrl), pending)
        if (!identity.emailVerified) return reply.redirect('/?error=email_not_verified')
        if (config.allowedEmails.length && !config.allowedEmails.includes(identity.email.toLowerCase())) {
          return reply.redirect('/?error=not_allowed')
        }
        const userId = await repo.upsertGoogleUser({ sub: identity.sub, email: identity.email, name: identity.name })
        startSession(reply, userId, secure)
        return reply.redirect(pending.returnTo)
      } catch (error) {
        request.log.warn({ code: errorCode(error) }, 'sign-in failed')
        return reply.redirect('/?error=sign_in_failed')
      }
    })

    fastify.post('/api/auth/logout', { config: publicRoute }, async (_request, reply) => {
      endSession(reply, secure)
      return reply.code(204).send()
    })
  }

  fastify.get('/api/groups', async (request) => repo.listGroups(request.ownerId))
  fastify.post<{ Body: NameInput }>('/api/groups', { schema: { body: nameBody } }, async (request, reply) => {
    const group = await repo.createGroup(request.ownerId, request.body.name.trim())
    return reply.code(201).send(group)
  })
  fastify.get<{ Params: { groupId: string } }>('/api/groups/:groupId/decks',
    { schema: { params: groupParams } }, async (request, reply) =>
      await repo.listDecks(request.ownerId, request.params.groupId) ?? notFound(reply),
  )
  fastify.post<{ Params: { groupId: string }; Body: NameInput }>('/api/groups/:groupId/decks',
    { schema: { params: groupParams, body: nameBody } }, async (request, reply) => {
      const deck = await repo.createDeck(request.ownerId, request.params.groupId, request.body.name.trim())
      return deck ? reply.code(201).send(deck) : notFound(reply)
    },
  )
  fastify.get<{ Params: { deckId: string } }>('/api/decks/:deckId',
    { schema: { params: deckParams } }, async (request, reply) =>
      await repo.getDeck(request.ownerId, request.params.deckId) ?? notFound(reply),
  )
  fastify.post<{ Params: { groupId: string }; Body: unknown }>('/api/groups/:groupId/import', {
    schema: { params: groupParams },
    bodyLimit: limits.importBytes,
    config: { rateLimit: importRateLimit },
    // The general sign-in check runs after the body is read, so this route checks first and a
    // signed-out caller cannot make the server read a large upload.
    onRequest: async (request, reply) => {
      if (!await resolveOwner(request)) return reply.code(401).send({ error: 'Sign in required.' })
    },
  }, async (request, reply) => {
    const file = parseDeckFile(request.body)
    if (!file.ok) return reply.code(400).send({ error: file.error })
    const deck = await repo.importDeck(request.ownerId, request.params.groupId, file.name, file.cards)
    return deck ? reply.code(201).send(deck) : notFound(reply)
  })
  fastify.get<{ Params: { deckId: string } }>('/api/decks/:deckId/export',
    { schema: { params: deckParams } }, async (request, reply) => {
      const deck = await repo.getDeck(request.ownerId, request.params.deckId)
      if (!deck) return notFound(reply)
      return reply.type('application/json; charset=utf-8')
        .header('Content-Disposition', 'attachment; filename="deck.flashcards.json"')
        .send(JSON.stringify(toDeckFile(deck.name, deck.cards), null, 2))
    },
  )
  fastify.delete<{ Params: { deckId: string } }>('/api/decks/:deckId',
    { schema: { params: deckParams } }, async (request, reply) =>
      await repo.deleteDeck(request.ownerId, request.params.deckId) ? reply.code(204).send() : notFound(reply),
  )
  fastify.post<{ Params: { deckId: string }; Body: CardInput }>('/api/decks/:deckId/cards',
    { schema: { params: deckParams, body: cardBody } }, async (request, reply) => {
      const card = await repo.addCard(request.ownerId, request.params.deckId, request.body)
      return card ? reply.code(201).send(card) : notFound(reply)
    },
  )
  fastify.put<{ Params: { deckId: string; cardId: string }; Body: CardInput }>('/api/decks/:deckId/cards/:cardId',
    { schema: { params: cardParams, body: cardBody } }, async ({ ownerId, params, body }, reply) =>
      await repo.updateCard(ownerId, params.deckId, params.cardId, body) ?? notFound(reply),
  )
  fastify.delete<{ Params: { deckId: string; cardId: string } }>('/api/decks/:deckId/cards/:cardId',
    { schema: { params: cardParams } }, async ({ ownerId, params }, reply) =>
      await repo.deleteCard(ownerId, params.deckId, params.cardId) ? reply.code(204).send() : notFound(reply),
  )
}

// Long card text is a mistake a user can easily make, so it is named instead of "Invalid request.".
function longCardSideMessage(error: unknown) {
  const [issue] = (error as Partial<FastifyError> | null)?.validation ?? []
  const side = issue?.keyword === 'maxLength' ? /^\/(front|back)$/.exec(issue.instancePath)?.[1] : undefined
  return side && `The ${side} is too long (the limit is ${limits.cardSide} characters).`
}

function errorCode(error: unknown) {
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
  return typeof code === 'string' && /^[A-Z0-9_]+$/.test(code) ? code : undefined
}
