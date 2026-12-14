import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const workspaceRoot = fileURLToPath(new URL('../../../', import.meta.url))

function port(name: string, fallback: number) {
  const value = Number(process.env[name] ?? fallback)
  if (!Number.isInteger(value) || value < 1 || value > 65535) throw new Error(`Invalid ${name}`)
  return value
}

export const DEMO_USER_ID = 'local-demo'
export const apiPort = () => port('API_PORT', 3000)
export const webPort = () => port('WEB_PORT', 5173)
export const databasePath = () => resolve(workspaceRoot, process.env.DATABASE_PATH || '.local/flashcards.sqlite')
export const logDirectory = () => resolve(workspaceRoot, process.env.LOG_DIR || '.local/logs')
