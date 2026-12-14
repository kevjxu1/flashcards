import type { Generated, Kysely } from 'kysely'
import { Migrator } from 'kysely'

export interface Database {
  users: { id: string }
  deck_groups: { id: string; owner_id: string; name: string }
  decks: { id: string; group_id: string; name: string; next_card_position: Generated<number> }
  cards: { id: string; deck_id: string; position: number; front: string; back: string }
}

export async function migrateDatabase(db: Kysely<Database>) {
  const migrator = new Migrator({
    db,
    provider: {
      async getMigrations() {
        return {
          // Name migrations by UTC creation time (YYYYMMDDHHmm).
          '202612140509': {
            async up(database) {
              await database.schema
                .createTable('users')
                .addColumn('id', 'text', (column) => column.primaryKey().notNull())
                .execute()
              await database.schema
                .createTable('deck_groups')
                .addColumn('id', 'text', (column) => column.primaryKey().notNull())
                .addColumn('owner_id', 'text', (column) => column.notNull().references('users.id'))
                .addColumn('name', 'text', (column) => column.notNull())
                .execute()
              await database.schema
                .createIndex('deck_groups_owner_idx')
                .on('deck_groups')
                .column('owner_id')
                .execute()
              await database.schema
                .createTable('decks')
                .addColumn('id', 'text', (column) => column.primaryKey().notNull())
                .addColumn('group_id', 'text', (column) => column.notNull().references('deck_groups.id'))
                .addColumn('name', 'text', (column) => column.notNull())
                .addColumn('next_card_position', 'integer', (column) => column.notNull().defaultTo(0))
                .execute()
              await database.schema
                .createIndex('decks_group_idx')
                .on('decks')
                .column('group_id')
                .execute()
              await database.schema
                .createTable('cards')
                .addColumn('id', 'text', (column) => column.primaryKey().notNull())
                .addColumn('deck_id', 'text', (column) => column.notNull().references('decks.id').onDelete('cascade'))
                .addColumn('position', 'integer', (column) => column.notNull())
                .addColumn('front', 'text', (column) => column.notNull())
                .addColumn('back', 'text', (column) => column.notNull())
                .addUniqueConstraint('cards_deck_position_key', ['deck_id', 'position'])
                .execute()
            },
          },
        }
      },
    },
  })
  const { error } = await migrator.migrateToLatest()
  if (error) throw error
}

export async function ensureUser(db: Kysely<Database>, id: string) {
  await db.insertInto('users').values({ id }).onConflict((conflict) => conflict.column('id').doNothing()).execute()
}
