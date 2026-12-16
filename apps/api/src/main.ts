import { createApp } from './app.js'
import { createGoogleAuth } from './auth/google.js'
import { ConfigError, DEMO_USER_ID, loadConfig } from './config.js'
import { openDatabase } from './data/connect.js'
import { ensureUser, migrateDatabase } from './data/database.js'
import { createRepository } from './data/repository.js'
import { maintainLogs, openLogDestination, scheduleLogMaintenance } from './logging.js'

function reportFailure(error: unknown) {
  console.error(error instanceof ConfigError ? error.message : error)
  process.exitCode = 1
}

async function main() {
  const config = loadConfig()
  const db = await openDatabase(config, (error) => console.error('Database pool error:', error.message))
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
    if (config.mode === 'debug') await ensureUser(db, DEMO_USER_ID)
    const logs = await openLogDestination(config.logDir, (error) => {
      if (app) {
        reportFailure(error)
        void stop().catch(reportFailure)
      }
    })
    destination = logs
    const repo = createRepository(db)
    const logger = { stream: logs.stream }
    const server = config.mode === 'debug'
      ? createApp(repo, {
        mode: 'debug',
        ownerId: DEMO_USER_ID,
        allowedOrigins: [config.port, config.webPort].flatMap((port) => [`http://127.0.0.1:${port}`, `http://localhost:${port}`]),
        logger,
      })
      : createApp(repo, {
        mode: config.mode,
        config,
        google: createGoogleAuth({
          clientId: config.googleClientId,
          clientSecret: config.googleClientSecret,
          redirectUri: `${config.publicBaseUrl}/api/auth/google/callback`,
        }),
        logger,
      })
    app = server
    await server.listen({ host: config.host, port: config.port })
    console.log(`Flashcards ${config.mode} server listening on ${config.host}:${config.port}`)
    stopMaintenance = scheduleLogMaintenance(
      () => maintainLogs(config.logDir, new Date(), logs.activeFile),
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
