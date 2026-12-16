import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const workspaceRoot = fileURLToPath(new URL('../../../', import.meta.url))

export const DEMO_USER_ID = 'local-demo'

export type AppMode = 'debug' | 'ppe' | 'production'

export interface DebugConfig {
  mode: 'debug'
  host: string
  port: number
  webPort: number
  databasePath: string
  logDir: string
}

export interface HostedConfig {
  mode: 'ppe' | 'production'
  host: string
  port: number
  publicBaseUrl: string
  secureCookies: boolean
  databaseUrl: string
  googleClientId: string
  googleClientSecret: string
  cookieSecrets: string[]
  allowedEmails: string[]
  trustProxy: boolean
  logDir: string
  staticDir: string
}

export type AppConfig = DebugConfig | HostedConfig

export class ConfigError extends Error {}

const loopbackHosts = new Set(['127.0.0.1', 'localhost', '::1'])
const modes: readonly string[] = ['debug', 'ppe', 'production']

// Used by the log maintenance job, which needs nothing else from the environment.
export function logDirectory(env: NodeJS.ProcessEnv = process.env) {
  return resolve(workspaceRoot, env.LOG_DIR || '.local/logs')
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const problems: string[] = []
  const text = (name: string) => env[name]?.trim() || undefined
  const required = (name: string) => {
    const value = text(name)
    if (!value) problems.push(`${name} is required`)
    return value ?? ''
  }
  const list = (name: string) => (text(name) ?? '').split(',').map((item) => item.trim()).filter(Boolean)
  const flag = (name: string, fallback: boolean) => {
    const value = text(name)?.toLowerCase()
    if (value === undefined) return fallback
    if (value !== 'true' && value !== 'false') problems.push(`${name} must be true or false`)
    return value === 'true'
  }
  const port = (name: string, fallback: number) => {
    const value = Number(text(name) ?? fallback)
    if (!Number.isInteger(value) || value < 1 || value > 65535) problems.push(`${name} must be a port number`)
    return value
  }

  const mode = text('APP_MODE') ?? 'production'
  if (!modes.includes(mode)) throw new ConfigError('APP_MODE must be debug, ppe, or production')

  const logDir = logDirectory(env)
  const apiPort = port('API_PORT', 3000)
  let config: AppConfig

  if (mode === 'debug') {
    const host = text('HOST') ?? '127.0.0.1'
    if (!loopbackHosts.has(host)) problems.push('HOST must be a loopback address when APP_MODE=debug')
    if (env.NODE_ENV === 'production') problems.push('APP_MODE=debug is not allowed when NODE_ENV=production')
    config = {
      mode,
      host,
      port: apiPort,
      webPort: port('WEB_PORT', 5173),
      databasePath: resolve(workspaceRoot, text('DATABASE_PATH') ?? '.local/flashcards.sqlite'),
      logDir,
    }
  } else {
    const baseUrl = parseBaseUrl(required('PUBLIC_BASE_URL'), problems)
    const databaseUrl = required('DATABASE_URL')
    if (databaseUrl && !/^postgres(ql)?:\/\//i.test(databaseUrl)) {
      problems.push('DATABASE_URL must be a PostgreSQL connection URL')
    }
    const cookieSecrets = list('COOKIE_SECRET')
    if (!cookieSecrets.length) problems.push('COOKIE_SECRET is required')
    else if (cookieSecrets.some((secret) => secret.length < 32)) {
      problems.push('COOKIE_SECRET values must each be at least 32 characters')
    }
    config = {
      mode: mode as 'ppe' | 'production',
      host: text('HOST') ?? '0.0.0.0',
      port: apiPort,
      publicBaseUrl: baseUrl?.origin ?? '',
      secureCookies: baseUrl?.protocol === 'https:',
      databaseUrl,
      googleClientId: required('GOOGLE_CLIENT_ID'),
      googleClientSecret: required('GOOGLE_CLIENT_SECRET'),
      cookieSecrets,
      allowedEmails: list('ALLOWED_EMAILS').map((email) => email.toLowerCase()),
      trustProxy: flag('TRUST_PROXY', true),
      logDir,
      staticDir: resolve(workspaceRoot, text('STATIC_DIR') ?? 'apps/web/dist'),
    }
  }

  if (problems.length) throw new ConfigError(`Invalid configuration: ${problems.join('; ')}.`)
  return config
}

function parseBaseUrl(value: string, problems: string[]) {
  if (!value) return undefined
  let url: URL
  try {
    url = new URL(value)
  } catch {
    problems.push('PUBLIC_BASE_URL must be a URL')
    return undefined
  }
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1'
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    problems.push('PUBLIC_BASE_URL must use https (http is allowed only for localhost)')
  }
  if (url.pathname !== '/' || url.search || url.hash || url.username || url.password) {
    problems.push('PUBLIC_BASE_URL must be an origin only, such as https://flashcards.example.com')
  }
  return url
}
