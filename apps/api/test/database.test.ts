import { sql } from 'kysely'
import { expect, test } from 'vitest'
import { migrateDatabase } from '../src/data/database.js'
import { openSqlite } from '../src/data/sqlite.js'

test('names migrations with real UTC YYYYMMDDHHmm timestamps and can run again safely', async () => {
  const db = await openSqlite(':memory:')
  try {
    await migrateDatabase(db)
    await migrateDatabase(db)
    const { rows } = await sql<{ name: string }>`select name from kysely_migration order by name`.execute(db)
    expect(rows.length).toBeGreaterThan(0)
    for (const { name } of rows) {
      expect(name).toMatch(/^\d{12}$/)
      const minute = `${name.slice(0, 4)}-${name.slice(4, 6)}-${name.slice(6, 8)}T${name.slice(8, 10)}:${name.slice(10)}`
      expect(new Date(`${minute}:00Z`).toISOString().startsWith(minute)).toBe(true)
    }
  } finally {
    await db.destroy()
  }
})
