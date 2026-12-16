import type { FastifyReply, FastifyRequest } from 'fastify'
import type { LoginChallenge } from './google.js'

const sessionCookie = 'fc_session'
const loginCookie = 'fc_login'
const sessionSeconds = 7 * 24 * 60 * 60
const loginSeconds = 10 * 60

const attributes = (secure: boolean) => ({ path: '/', httpOnly: true, sameSite: 'lax' as const, secure })

export interface PendingLogin extends LoginChallenge {
  returnTo: string
}

// Sessions are signed cookies holding the user id and an expiry, so replicas share no state.
export function startSession(reply: FastifyReply, userId: string, secure: boolean, now = Date.now()) {
  const expires = Math.floor(now / 1000) + sessionSeconds
  reply.setCookie(sessionCookie, `${userId}.${expires}`, { ...attributes(secure), signed: true, maxAge: sessionSeconds })
}

export function readSession(request: FastifyRequest, now = Date.now()): string | undefined {
  const raw = request.cookies[sessionCookie]
  if (!raw) return undefined
  const unsigned = request.unsignCookie(raw)
  if (!unsigned.valid || !unsigned.value) return undefined
  const [userId, expires] = unsigned.value.split('.')
  return userId && Number(expires) * 1000 > now ? userId : undefined
}

export function endSession(reply: FastifyReply, secure: boolean) {
  reply.clearCookie(sessionCookie, attributes(secure))
}

export function holdLogin(reply: FastifyReply, pending: PendingLogin, secure: boolean) {
  const value = Buffer.from(JSON.stringify(pending)).toString('base64url')
  reply.setCookie(loginCookie, value, { ...attributes(secure), signed: true, maxAge: loginSeconds })
}

// The sign-in state is single use: reading it also clears it.
export function takeLogin(request: FastifyRequest, reply: FastifyReply, secure: boolean): PendingLogin | undefined {
  const raw = request.cookies[loginCookie]
  reply.clearCookie(loginCookie, attributes(secure))
  if (!raw) return undefined
  const unsigned = request.unsignCookie(raw)
  if (!unsigned.valid || !unsigned.value) return undefined
  try {
    const pending: unknown = JSON.parse(Buffer.from(unsigned.value, 'base64url').toString('utf8'))
    if (!pending || typeof pending !== 'object') return undefined
    const { state, nonce, codeVerifier, returnTo } = pending as Record<string, unknown>
    return [state, nonce, codeVerifier, returnTo].every((item) => typeof item === 'string')
      ? pending as PendingLogin
      : undefined
  } catch {
    return undefined
  }
}

// Only same-site relative paths may be used as the post-sign-in destination.
export function safeReturnTo(value: string | undefined) {
  return value && /^\/(?![/\\])[^\\\r\n]*$/.test(value) && value.length <= 200 ? value : '/'
}
