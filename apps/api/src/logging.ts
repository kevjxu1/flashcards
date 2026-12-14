import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, readdir, rename, rm } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { Writable } from 'node:stream'
import { finished } from 'node:stream/promises'
import { createStream } from 'rotating-file-stream'
import { create } from 'tar'

const dayMs = 24 * 60 * 60 * 1000
const uuid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}'
const fileDate = new RegExp(`^flashcards-(\\d{4}-\\d{2}-\\d{2})-${uuid}-\\d+\\.jsonl(?:\\.tar\\.gz(?:\\.tmp-${uuid})?)?$`)
const utcDate = (date: Date) => date.toISOString().slice(0, 10)
const midnight = (date: string) => Date.parse(`${date}T00:00:00.000Z`)

export async function openLogDestination(directory: string, onError: (error: Error) => void) {
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const startupId = randomUUID()
  const rotating = createStream(
    (period) => period
      ? `flashcards-${utcDate(period.time)}-${startupId}-${period.index}.jsonl`
      : `flashcards-${startupId}.active`,
    { path: directory, interval: '1d', intervalBoundary: true, intervalUTC: true, immutable: true, mode: 0o600 },
  )
  let activeFile: string | undefined
  rotating.on('open', (path) => { activeFile = basename(path) })
  const stream: Writable = rotating
  stream.on('error', onError)
  await once(stream, 'open')
  return {
    stream,
    activeFile: () => activeFile,
    async close() {
      const done = finished(stream, { cleanup: true })
      stream.end()
      await done
    },
  }
}

export async function maintainLogs(
  directory: string,
  now = new Date(),
  activeFile: () => string | undefined = () => undefined,
) {
  const today = midnight(utcDate(now))
  let entries
  try {
    entries = await readdir(directory, { withFileTypes: true })
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
      return { archived: 0, expired: 0 }
    }
    throw error
  }
  const dated = entries.flatMap((entry) => {
    const date = entry.isFile() ? fileDate.exec(entry.name)?.[1] : undefined
    if (!date) return []
    const timestamp = midnight(date)
    if (!Number.isFinite(timestamp) || utcDate(new Date(timestamp)) !== date) return []
    return [{ name: entry.name, age: (today - timestamp) / dayMs }]
  })
  const errors: unknown[] = []
  let expired = 0
  let archived = 0
  for (const { name, age } of dated) {
    if (age < 30 || name === activeFile()) continue
    try {
      await rm(join(directory, name), { force: true })
      expired++
    } catch (error) {
      errors.push(error)
    }
  }
  for (const { name, age } of dated) {
    if (age < 7 || age >= 30 || !name.endsWith('.jsonl') || name === activeFile()) continue
    try {
      await archiveLog(directory, name)
      archived++
    } catch (error) {
      errors.push(error)
    }
  }
  if (errors.length) throw new AggregateError(errors, 'Log maintenance could not process every eligible file.')
  return { archived, expired }
}

async function archiveLog(directory: string, name: string) {
  const archive = join(directory, `${name}.tar.gz`)
  const temporary = `${archive}.tmp-${randomUUID()}`
  try {
    await create({ cwd: directory, file: temporary, gzip: true, strict: true, mode: 0o600 }, [name])
    await rename(temporary, archive)
  } finally {
    await rm(temporary, { force: true })
  }
  await rm(join(directory, name), { force: true })
}

export function scheduleLogMaintenance(run: () => Promise<unknown>, onError: () => void) {
  let stopped = false
  let timer: NodeJS.Timeout | undefined
  async function cycle() {
    try {
      await run()
    } catch {
      onError()
    }
    if (!stopped) {
      const now = new Date()
      const nextRun = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 5)
      timer = setTimeout(() => { running = cycle() }, nextRun - now.getTime()).unref()
    }
  }
  let running = cycle()
  return async () => {
    stopped = true
    clearTimeout(timer)
    await running
  }
}
