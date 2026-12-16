import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import EmbeddedPostgres from 'embedded-postgres'
import pg from 'pg'

export interface TestPostgres {
  createDatabase(): Promise<{ url: string; drop(): Promise<void> }>
  stop(): Promise<void>
}

function freePort() {
  return new Promise<number>((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo
      server.close(() => resolve(port))
    })
  })
}

// Starts a throwaway PostgreSQL, or uses the server in TEST_DATABASE_URL, which needs permission to create databases.
export async function startTestPostgres(): Promise<TestPostgres> {
  let adminUrl = process.env.TEST_DATABASE_URL
  let stopCluster = async () => {}
  if (!adminUrl) {
    const directory = await mkdtemp(join(tmpdir(), 'flashcards-pg-'))
    const port = await freePort()
    const server = new EmbeddedPostgres({
      databaseDir: directory,
      user: 'postgres',
      password: 'postgres',
      port,
      persistent: false,
      // Match a real deployment: UTF-8 storage (the Windows default cannot hold emoji).
      initdbFlags: ['--encoding=UTF8', '--locale=C'],
      onLog: () => {},
      onError: () => {},
    })
    await server.initialise()
    await server.start()
    adminUrl = `postgres://postgres:postgres@127.0.0.1:${port}/postgres`
    stopCluster = async () => {
      await server.stop()
      await rm(directory, { recursive: true, force: true })
    }
  }
  const connectionString = adminUrl
  const asAdmin = async (statement: string) => {
    const client = new pg.Client({ connectionString })
    await client.connect()
    try {
      await client.query(statement)
    } finally {
      await client.end()
    }
  }
  return {
    async createDatabase() {
      const name = `flashcards_test_${randomUUID().replaceAll('-', '')}`
      await asAdmin(`create database ${name}`)
      const url = new URL(connectionString)
      url.pathname = `/${name}`
      return { url: url.toString(), drop: () => asAdmin(`drop database ${name} with (force)`) }
    },
    stop: stopCluster,
  }
}
