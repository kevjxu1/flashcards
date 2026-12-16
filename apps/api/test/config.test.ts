import { expect, test } from 'vitest'
import { ConfigError, loadConfig } from '../src/config.js'

const secret = 'a-cookie-secret-with-at-least-32-chars!'
const hosted = {
  APP_MODE: 'ppe',
  PUBLIC_BASE_URL: 'https://ppe.example.com/',
  DATABASE_URL: 'postgres://app:pw@db.example.com/flashcards?sslmode=require',
  GOOGLE_CLIENT_ID: 'client-id',
  GOOGLE_CLIENT_SECRET: 'client-secret',
  COOKIE_SECRET: secret,
}

function failure(env: NodeJS.ProcessEnv) {
  try {
    loadConfig(env)
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError)
    return (error as Error).message
  }
  throw new Error('Expected the configuration to be rejected.')
}

test('fails closed: with nothing set it requires every hosted setting', () => {
  const message = failure({})
  for (const name of ['PUBLIC_BASE_URL', 'DATABASE_URL', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'COOKIE_SECRET']) {
    expect(message).toContain(name)
  }
})

test('loads a hosted configuration and normalizes it', () => {
  const config = loadConfig({ ...hosted, ALLOWED_EMAILS: ' A@Example.com, b@example.com ,', COOKIE_SECRET: `${secret},${secret}2` })
  expect(config).toMatchObject({
    mode: 'ppe',
    host: '0.0.0.0',
    publicBaseUrl: 'https://ppe.example.com',
    secureCookies: true,
    trustProxy: true,
    allowedEmails: ['a@example.com', 'b@example.com'],
    cookieSecrets: [secret, `${secret}2`],
  })
})

test('rejects unsafe hosted settings without echoing secret values', () => {
  const message = failure({
    ...hosted,
    PUBLIC_BASE_URL: 'http://ppe.example.com',
    DATABASE_URL: 'mysql://db/flashcards',
    COOKIE_SECRET: 'short-secret',
    TRUST_PROXY: 'maybe',
  })
  expect(message).toContain('PUBLIC_BASE_URL must use https')
  expect(message).toContain('DATABASE_URL must be a PostgreSQL connection URL')
  expect(message).toContain('COOKIE_SECRET values must each be at least 32 characters')
  expect(message).toContain('TRUST_PROXY must be true or false')
  expect(message).not.toMatch(/short-secret|client-secret|pw@/)
  expect(failure({ ...hosted, PUBLIC_BASE_URL: 'https://ppe.example.com/app' })).toContain('origin only')
  expect(loadConfig({ ...hosted, PUBLIC_BASE_URL: 'http://127.0.0.1:3000' })).toMatchObject({ secureCookies: false })
})

test('debug mode stays local-only', () => {
  expect(loadConfig({ APP_MODE: 'debug' })).toMatchObject({ mode: 'debug', host: '127.0.0.1', port: 3000, webPort: 5173 })
  expect(failure({ APP_MODE: 'debug', HOST: '0.0.0.0' })).toContain('loopback')
  expect(failure({ APP_MODE: 'debug', NODE_ENV: 'production' })).toContain('NODE_ENV=production')
  expect(failure({ APP_MODE: 'staging' })).toContain('APP_MODE must be debug, ppe, or production')
})
