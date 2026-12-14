import { mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import SQLite from 'better-sqlite3'
import { Kysely, SqliteDialect } from 'kysely'
import type { Database } from './database.js'

export async function openSqlite(path: string) {
  if (path !== ':memory:') await mkdir(dirname(path), { recursive: true })
  const database = new SQLite(path, { timeout: 5000 })
  try {
    database.pragma('foreign_keys = ON')
    database.pragma('journal_mode = WAL')
    return new Kysely<Database>({ dialect: new SqliteDialect({ database }) })
  } catch (error) {
    database.close()
    throw error
  }
}
