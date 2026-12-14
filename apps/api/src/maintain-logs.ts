import { logDirectory } from './config.js'
import { maintainLogs } from './logging.js'

try {
  const result = await maintainLogs(logDirectory())
  console.log(`Logs archived: ${result.archived}. Expired files removed: ${result.expired}.`)
} catch (error) {
  console.error(error)
  process.exitCode = 1
}
