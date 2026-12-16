import { openSqlite } from '../src/data/sqlite.js'
import { describeRepository } from './support/repository-suite.js'

describeRepository('repository on SQLite', async () => {
  const db = await openSqlite(':memory:')
  return { db, close: () => db.destroy() }
})
