import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import cookie from '@fastify/cookie'
import type { DeckSummary, Group, SessionInfo } from '@flashcards/contracts'
import type { FastifyInstance } from 'fastify'
import type { Kysely } from 'kysely'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest'
import { createApp } from '../src/app.js'
import type { GoogleAuth, GoogleIdentity } from '../src/auth/google.js'
import { safeReturnTo } from '../src/auth/session.js'
import type { HostedConfig } from '../src/config.js'
import type { Database } from '../src/data/database.js'
import { migrateDatabase } from '../src/data/database.js'
import type { FlashcardRepository } from '../src/data/repository.js'
import { createRepository } from '../src/data/repository.js'
import { openSqlite } from '../src/data/sqlite.js'

type Response = Awaited<ReturnType<FastifyInstance['inject']>>

const host = 'ppe.example.com'
const origin = `https://${host}`
const secret = 'a-cookie-secret-with-at-least-32-chars!'
const ada: GoogleIdentity = { sub: 'sub-ada', email: 'ada@example.com', emailVerified: true, name: 'Ada' }
const grace: GoogleIdentity = { sub: 'sub-grace', email: 'grace@example.com', emailVerified: true, name: 'Grace' }

let staticDir: string
let db: Kysely<Database>
let repo: FlashcardRepository
const apps: FastifyInstance[] = []

beforeAll(async () => {
  staticDir = await mkdtemp(join(tmpdir(), 'flashcards-static-'))
  await mkdir(join(staticDir, 'assets'))
  await writeFile(join(staticDir, 'index.html'), '<!doctype html><title>Flashcards</title><div id="root"></div>')
  await writeFile(join(staticDir, 'assets', 'app.js'), 'console.log("app")')
})
afterAll(async () => {
  await rm(staticDir, { recursive: true, force: true })
})
beforeEach(async () => {
  db = await openSqlite(':memory:')
  await migrateDatabase(db)
  repo = createRepository(db)
})
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()))
  await db.destroy()
})

function fakeGoogle(result: GoogleIdentity | Error) {
  const finished: { url: string; state: string; codeVerifier: string }[] = []
  const google: GoogleAuth = {
    async start() {
      return {
        url: 'https://accounts.google.test/auth?client_id=id',
        challenge: { state: 'state-1', nonce: 'nonce-1', codeVerifier: 'verifier-1' },
      }
    },
    async finish(url, challenge) {
      finished.push({ url: url.href, state: challenge.state, codeVerifier: challenge.codeVerifier })
      if (result instanceof Error) throw result
      return result
    },
  }
  return { google, finished }
}

function buildApp(options: {
  identity?: GoogleIdentity | Error
  allowedEmails?: string[]
  rateLimit?: { max: number; timeWindow: string }
  repository?: FlashcardRepository
} = {}) {
  const config: HostedConfig = {
    mode: 'ppe',
    host: '0.0.0.0',
    port: 3000,
    publicBaseUrl: origin,
    secureCookies: true,
    databaseUrl: 'postgres://unused',
    googleClientId: 'id',
    googleClientSecret: 'client-secret',
    cookieSecrets: [secret],
    allowedEmails: options.allowedEmails ?? [],
    trustProxy: true,
    logDir: '',
    staticDir,
  }
  const { google, finished } = fakeGoogle(options.identity ?? ada)
  const app = createApp(options.repository ?? repo, { mode: 'ppe', config, google, rateLimit: options.rateLimit })
  apps.push(app)
  return { app, finished }
}

const setCookie = (response: Response, name: string) => {
  const header = response.headers['set-cookie']
  const lines = Array.isArray(header) ? header : header ? [header] : []
  return lines.find((line) => line.startsWith(`${name}=`))
}
const pair = (line: string | undefined) => line?.split(';', 1)[0] ?? ''

async function signIn(app: FastifyInstance, returnTo?: string) {
  const login = await app.inject({
    method: 'GET',
    url: `/api/auth/google/login${returnTo ? `?returnTo=${encodeURIComponent(returnTo)}` : ''}`,
    headers: { host },
  })
  const callback = await app.inject({
    method: 'GET',
    url: '/api/auth/google/callback?code=code-1&state=state-1',
    headers: { host, cookie: pair(setCookie(login, 'fc_login')) },
  })
  return { login, callback, session: pair(setCookie(callback, 'fc_session')) }
}

const asUser = (session: string) => ({ host, origin, cookie: session })

describe('static client and probes', () => {
  test('serves the app shell with security headers, caches assets, and keeps API errors as JSON', async () => {
    const { app } = buildApp()
    const shell = await app.inject({ url: '/', headers: { host } })
    expect(shell.statusCode).toBe(200)
    expect(shell.body).toContain('<div id="root">')
    expect(shell.headers['cache-control']).toBe('no-cache')
    expect(shell.headers['content-security-policy']).toContain("default-src 'self'")
    expect(shell.headers['strict-transport-security']).toBeDefined()
    expect(shell.headers['x-content-type-options']).toBe('nosniff')

    const asset = await app.inject({ url: '/assets/app.js', headers: { host } })
    expect(asset.headers['cache-control']).toBe('public, max-age=31536000, immutable')
    const route = await app.inject({ url: '/groups/anything', headers: { host } })
    expect(route.statusCode).toBe(200)
    expect(route.body).toContain('<div id="root">')

    const { session } = await signIn(app)
    const missing = await app.inject({ url: '/api/nope', headers: asUser(session) })
    expect(missing.statusCode).toBe(404)
    expect(missing.json()).toEqual({ error: 'Not found.' })
    expect(missing.headers['cache-control']).toBe('no-store')
  })

  test('answers platform probes from any host, and reports an unreachable database as not ready', async () => {
    const { app } = buildApp()
    const probe = { host: '10.0.0.4:3000' }
    expect((await app.inject({ url: '/api/health', headers: probe })).json()).toEqual({ status: 'ok' })
    expect((await app.inject({ url: '/api/ready', headers: probe })).json()).toEqual({ status: 'ready' })

    const broken = { ...repo, ping: async () => { throw new Error('connection refused to db.internal') } }
    const down = await buildApp({ repository: broken }).app.inject({ url: '/api/ready', headers: probe })
    expect(down.statusCode).toBe(503)
    expect(down.body).not.toContain('db.internal')
  })
})

describe('host and origin rules', () => {
  test('accepts only the public host, and requires a matching Origin for changes', async () => {
    const { app } = buildApp()
    const { session } = await signIn(app)
    const create = (headers: Record<string, string>) =>
      app.inject({ method: 'POST', url: '/api/groups', headers, payload: { name: 'Spanish' } })

    expect((await app.inject({ url: '/api/groups', headers: { host: 'other.example.com', cookie: session } })).statusCode).toBe(403)
    expect((await app.inject({ url: '/', headers: { host: 'other.example.com' } })).statusCode).toBe(403)
    expect((await create({ host, cookie: session })).statusCode).toBe(403)
    expect((await create({ host, cookie: session, origin: 'https://evil.example' })).statusCode).toBe(403)
    expect((await create({ host: host.toUpperCase(), cookie: session, origin })).statusCode).toBe(201)
    expect((await app.inject({ url: '/api/groups', headers: { host, cookie: session, origin } })).statusCode).toBe(200)
    expect((await app.inject({ url: '/api/groups', headers: { host, cookie: session, origin: 'https://evil.example' } })).statusCode).toBe(403)
  })

  test('rate limits callers, including signed-out ones, but never the probes', async () => {
    const { app } = buildApp({ rateLimit: { max: 3, timeWindow: '1 minute' } })
    const statuses: number[] = []
    for (let index = 0; index < 5; index++) {
      statuses.push((await app.inject({ url: '/api/groups', headers: { host } })).statusCode)
    }
    expect(statuses).toEqual([401, 401, 401, 429, 429])
    expect((await app.inject({ url: '/api/groups', headers: { host } })).json()).toEqual({ error: 'Too many requests.' })
    for (let index = 0; index < 6; index++) {
      expect((await app.inject({ url: '/api/health', headers: { host: '10.0.0.4' } })).statusCode).toBe(200)
    }
  })
})

describe('deck export and import', () => {
  const file = { format: 'flashcards-deck', version: 1, name: 'Deck', cards: [{ front: 'F', back: 'B' }] }

  async function signedInGroup() {
    const { app } = buildApp()
    const { session } = await signIn(app)
    const created = await app.inject({ method: 'POST', url: '/api/groups', headers: asUser(session), payload: { name: 'G' } })
    return { app, session, url: `/api/groups/${created.json<Group>().id}/import` }
  }

  test('requires sign-in before the upload is read, and a matching Origin', async () => {
    const { app, session, url } = await signedInGroup()
    const signedOut = { host, origin }

    expect((await app.inject({ method: 'POST', url, headers: signedOut, payload: file })).statusCode).toBe(401)
    // The sign-in check comes first, so an oversized upload is told to sign in rather than that it is too large.
    const oversized = { ...file, name: 'x'.repeat(6 * 1024 * 1024) }
    expect((await app.inject({ method: 'POST', url, headers: signedOut, payload: oversized })).statusCode).toBe(401)
    expect((await app.inject({ method: 'POST', url, headers: { host, cookie: session }, payload: file })).statusCode).toBe(403)

    const imported = await app.inject({ method: 'POST', url, headers: asUser(session), payload: file })
    expect(imported.statusCode).toBe(201)
    const exportUrl = `/api/decks/${imported.json<DeckSummary>().id}/export`
    expect((await app.inject({ url: exportUrl, headers: { host } })).statusCode).toBe(401)
    expect(JSON.parse((await app.inject({ url: exportUrl, headers: asUser(session) })).body)).toEqual(file)
  })

  test('allows only ten imports a minute', async () => {
    const { app, session, url } = await signedInGroup()
    const statuses: number[] = []
    for (let index = 0; index < 11; index++) {
      statuses.push((await app.inject({ method: 'POST', url, headers: asUser(session), payload: { format: 'other' } })).statusCode)
    }
    expect(statuses).toEqual([...Array<number>(10).fill(400), 429])
    expect((await app.inject({ method: 'POST', url: '/api/groups', headers: asUser(session), payload: { name: 'Still works' } })).statusCode).toBe(201)
  })
})

describe('sign-in', () => {
  test('rejects signed-out API calls and reports no user', async () => {
    const { app } = buildApp()
    const blocked = await app.inject({ url: '/api/groups', headers: { host } })
    expect(blocked.statusCode).toBe(401)
    expect(blocked.json()).toEqual({ error: 'Sign in required.' })
    const me = await app.inject({ url: '/api/auth/me', headers: { host } })
    expect(me.json<SessionInfo>()).toEqual({ environment: 'ppe', user: null })
  })

  test('signs in with Google, keeps each user separate, and signs out', async () => {
    const first = buildApp()
    const { login, callback, session } = await signIn(first.app, '/groups')
    expect(login.statusCode).toBe(302)
    expect(login.headers.location).toBe('https://accounts.google.test/auth?client_id=id')
    expect(setCookie(login, 'fc_login')).toMatch(/HttpOnly.*Secure.*SameSite=Lax|SameSite=Lax.*HttpOnly.*Secure|Secure.*HttpOnly.*SameSite=Lax/i)
    expect(callback.statusCode).toBe(302)
    expect(callback.headers.location).toBe('/groups')
    expect(first.finished).toEqual([{
      url: `${origin}/api/auth/google/callback?code=code-1&state=state-1`,
      state: 'state-1',
      codeVerifier: 'verifier-1',
    }])
    const cookieLine = setCookie(callback, 'fc_session') ?? ''
    for (const attribute of [/HttpOnly/i, /Secure/i, /SameSite=Lax/i, /Path=\//i, /Max-Age=604800/i]) {
      expect(cookieLine).toMatch(attribute)
    }

    expect((await first.app.inject({ url: '/api/auth/me', headers: asUser(session) })).json<SessionInfo>())
      .toEqual({ environment: 'ppe', user: { name: 'Ada', email: 'ada@example.com' } })
    const created = await first.app.inject({ method: 'POST', url: '/api/groups', headers: asUser(session), payload: { name: 'Mine' } })
    expect(created.statusCode).toBe(201)

    const second = await signIn(buildApp({ identity: grace }).app)
    const graceApp = apps.at(-1)!
    expect((await graceApp.inject({ url: '/api/groups', headers: asUser(second.session) })).json()).toEqual([])
    expect((await first.app.inject({ url: '/api/groups', headers: asUser(session) })).json()).toHaveLength(1)

    const logout = await first.app.inject({ method: 'POST', url: '/api/auth/logout', headers: asUser(session) })
    expect(logout.statusCode).toBe(204)
    expect(setCookie(logout, 'fc_session')).toMatch(/Expires=Thu, 01 Jan 1970/)
  })

  test('refuses forged, tampered, expired, and orphaned sessions', async () => {
    const { app } = buildApp()
    const { session } = await signIn(app)
    const userId = decodeURIComponent(session.split('=')[1] ?? '').split('.')[0] ?? ''
    const future = Math.floor(Date.now() / 1000) + 3600
    const tampered = `${session.slice(0, -1)}${session.endsWith('A') ? 'B' : 'A'}`
    const signed = (value: string) => `fc_session=${encodeURIComponent(cookie.sign(value, secret))}`
    const attempts = [
      `fc_session=${userId}.${future}`,
      tampered,
      signed(`${userId}.1`),
      signed(`${randomUUID()}.${future}`),
      signed(`${userId}`),
    ]
    for (const attempt of attempts) {
      expect((await app.inject({ url: '/api/groups', headers: asUser(attempt) })).statusCode).toBe(401)
    }
    expect((await app.inject({ url: '/api/groups', headers: asUser(session) })).statusCode).toBe(200)
  })

  test('limits sign-in to verified, allowed emails and creates no account otherwise', async () => {
    const outsider = buildApp({ identity: grace, allowedEmails: ['ada@example.com'] })
    const denied = await signIn(outsider.app)
    expect(denied.callback.headers.location).toBe('/?error=not_allowed')
    expect(denied.session).toBe('')
    expect(await db.selectFrom('users').select('id').execute()).toEqual([])

    const unverified = await signIn(buildApp({ identity: { ...ada, emailVerified: false } }).app)
    expect(unverified.callback.headers.location).toBe('/?error=email_not_verified')
    expect(unverified.session).toBe('')

    const allowed = await signIn(buildApp({ identity: { ...ada, email: 'Ada@Example.com' }, allowedEmails: ['ada@example.com'] }).app)
    expect(allowed.callback.headers.location).toBe('/')
    expect(allowed.session).toContain('fc_session=')
  })

  test('fails sign-in safely when the state is missing, altered, or the provider errors', async () => {
    const { app } = buildApp({ identity: new Error('provider said: secret detail') })
    const callback = (headers: Record<string, string>) =>
      app.inject({ method: 'GET', url: '/api/auth/google/callback?code=c&state=state-1', headers })

    expect((await callback({ host })).headers.location).toBe('/?error=sign_in_failed')
    expect((await callback({ host, cookie: 'fc_login=forged.value' })).headers.location).toBe('/?error=sign_in_failed')
    const login = await app.inject({ url: '/api/auth/google/login', headers: { host } })
    const failed = await callback({ host, cookie: pair(setCookie(login, 'fc_login')) })
    expect(failed.headers.location).toBe('/?error=sign_in_failed')
    expect(setCookie(failed, 'fc_session')).toBeUndefined()
    expect(failed.body).not.toContain('secret detail')
  })

  test('only returns to same-site relative paths after sign-in', () => {
    expect(['/', '/groups?x=1', '/a/b'].map(safeReturnTo)).toEqual(['/', '/groups?x=1', '/a/b'])
    for (const unsafe of [undefined, '', 'groups', '//evil.example', '/\\evil.example', 'https://evil.example', '/ok\r\nSet-Cookie: x=1', `/${'a'.repeat(300)}`]) {
      expect(safeReturnTo(unsafe)).toBe('/')
    }
  })
})
