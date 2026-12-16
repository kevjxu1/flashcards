import { Kysely, PostgresDialect } from 'kysely'
import pg from 'pg'
import type { Database } from './database.js'

export function openPostgres(connectionString: string, onPoolError: (error: Error) => void) {
  const pool = new pg.Pool({
    connectionString,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  })
  // An unhandled error on an idle client would otherwise crash the process.
  pool.on('error', onPoolError)
  return new Kysely<Database>({ dialect: new PostgresDialect({ pool }) })
}
