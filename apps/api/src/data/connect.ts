import type { Kysely } from 'kysely'
import type { AppConfig } from '../config.js'
import type { Database } from './database.js'

// Drivers load lazily, so a PostgreSQL deployment never needs the SQLite native module.
export async function openDatabase(
  config: AppConfig,
  onPoolError: (error: Error) => void = () => {},
): Promise<Kysely<Database>> {
  if (config.mode === 'debug') {
    const { openSqlite } = await import('./sqlite.js')
    return openSqlite(config.databasePath)
  }
  const { openPostgres } = await import('./postgres.js')
  return openPostgres(config.databaseUrl, onPoolError)
}
