import { afterAll, beforeAll } from 'vitest'
import { openPostgres } from '../src/data/postgres.js'
import { startTestPostgres } from './support/postgres.js'
import type { TestPostgres } from './support/postgres.js'
import { describeRepository } from './support/repository-suite.js'

let server: TestPostgres
beforeAll(async () => {
  server = await startTestPostgres()
}, 120_000)
afterAll(async () => {
  await server?.stop()
})

describeRepository('repository on PostgreSQL', async () => {
  const database = await server.createDatabase()
  const db = openPostgres(database.url, () => {})
  return {
    db,
    close: async () => {
      await db.destroy()
      await database.drop()
    },
  }
})
