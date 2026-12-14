import { createApp } from './app.js'
import { apiPort, databasePath, DEMO_USER_ID, logDirectory, webPort } from './config.js'
import { ensureUser, migrateDatabase } from './data/database.js'
import { createRepository } from './data/repository.js'
import { openSqlite } from './data/sqlite.js'
import { maintainLogs, openLogDestination, scheduleLogMaintenance } from './logging.js'

function reportFailure(error: unknown) {
  console.error(error)
  process.exitCode = 1
}

async function main() {
  const port = apiPort()
  const browserPort = webPort()
  const allowedOrigins = [port, browserPort].flatMap((localPort) =>
    [`http://127.0.0.1:${localPort}`, `http://localhost:${localPort}`],
  )
  const directory = logDirectory()
  const db = await openSqlite(databasePath())
  let destination: Awaited<ReturnType<typeof openLogDestination>> | undefined
  let app: ReturnType<typeof createApp> | undefined
  let stopMaintenance: ReturnType<typeof scheduleLogMaintenance> | undefined
  let closing: Promise<void> | undefined

  const stop = () => closing ??= (async () => {
    try {
      await stopMaintenance?.()
      await app?.close()
    } finally {
      await Promise.all([db.destroy(), destination?.close()])
    }
  })()

  try {
    await migrateDatabase(db)
    await ensureUser(db, DEMO_USER_ID)
    const logs = await openLogDestination(directory, (error) => {
      if (app) {
        reportFailure(error)
        void stop().catch(reportFailure)
      }
    })
    destination = logs
    const server = createApp(createRepository(db), {
      ownerId: DEMO_USER_ID,
      allowedOrigins,
      logger: { stream: logs.stream },
    })
    app = server
    await server.listen({ host: '127.0.0.1', port })
    stopMaintenance = scheduleLogMaintenance(
      () => maintainLogs(directory, new Date(), logs.activeFile),
      () => server.log.error('Log maintenance failed; run it again after checking the log directory.'),
    )
    process.once('SIGINT', () => { void stop().catch(reportFailure) })
    process.once('SIGTERM', () => { void stop().catch(reportFailure) })
  } catch (error) {
    await stop().catch(reportFailure)
    throw error
  }
}

await main().catch(reportFailure)
