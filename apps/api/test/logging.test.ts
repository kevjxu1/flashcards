import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, readdir, rm, rmdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Writable } from 'node:stream'
import { extract } from 'tar'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { maintainLogs, openLogDestination, scheduleLogMaintenance } from '../src/logging.js'

const name = (date: string) => `flashcards-${date}-11111111-2222-4333-8444-555555555555-1.jsonl`
const now = new Date('2026-01-31T00:05:00Z')
const log = '{"msg":"example"}\n'
let directory: string

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'flashcards-logs-'))
})

afterEach(async () => {
  vi.useRealTimers()
  await rm(directory, { recursive: true, force: true })
})

function write(stream: Writable, data: string) {
  return new Promise<void>((resolve, reject) => {
    stream.write(data, (error) => { if (error) reject(error); else resolve() })
  })
}

test('rotates live log files at midnight UTC without compressing them', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  vi.setSystemTime(new Date('2026-01-31T23:59:59.000Z'))
  const onError = vi.fn()
  const logs = await openLogDestination(directory, onError)
  let first: string | undefined
  let second: string | undefined
  try {
    first = logs.activeFile()
    await write(logs.stream, '{"day":1}\n')
    const opened = once(logs.stream, 'open')
    await vi.advanceTimersByTimeAsync(1500)
    await opened
    second = logs.activeFile()
    await write(logs.stream, '{"day":2}\n')
  } finally {
    await logs.close()
  }
  expect(onError).not.toHaveBeenCalled()
  expect(first).toMatch(/^flashcards-2026-01-31-.*\.jsonl$/)
  expect(second).toBe(first?.replace('2026-01-31', '2026-02-01'))
  expect(await readFile(join(directory, first!), 'utf8')).toBe('{"day":1}\n')
  expect(await readFile(join(directory, second!), 'utf8')).toBe('{"day":2}\n')
})

test('catches up on missed dates using the original UTC date rather than file timestamps', async () => {
  const today = name('2026-01-31')
  const six = name('2026-01-25')
  const seven = name('2026-01-24')
  const twentyNine = name('2026-01-02')
  const thirty = name('2026-01-01')
  const thirtyOne = `${name('2025-12-31')}.tar.gz`
  const invalid = name('2026-02-31')
  const future = name('2026-02-01')
  const active = name('2026-01-23')
  for (const file of [today, six, seven, twentyNine, thirty, thirtyOne, invalid, future, active, 'notes.log']) {
    await writeFile(join(directory, file), log)
  }

  const sweep = () => maintainLogs(directory, now, () => active)
  expect(await sweep()).toEqual({ archived: 2, expired: 2 })
  expect((await readdir(directory)).sort()).toEqual([
    today, six, `${seven}.tar.gz`, `${twentyNine}.tar.gz`, invalid, future, active, 'notes.log',
  ].sort())
  expect(await sweep()).toEqual({ archived: 0, expired: 0 })
  const unpacked = join(directory, 'unpacked')
  await mkdir(unpacked)
  await extract({ cwd: unpacked, file: join(directory, `${seven}.tar.gz`), strict: true })
  expect(await readFile(join(unpacked, seven), 'utf8')).toBe(log)

  expect(await maintainLogs(directory, new Date('2026-02-01T00:05:00Z'), () => active))
    .toEqual({ archived: 1, expired: 1 })
  expect(await readdir(directory)).not.toContain(`${twentyNine}.tar.gz`)
})

test('preserves the original log if publishing the archive fails and recovers on retry', async () => {
  const file = name('2026-01-24')
  const source = join(directory, file)
  const archive = join(directory, `${file}.tar.gz`)
  await writeFile(source, log)
  await mkdir(archive)

  await expect(maintainLogs(directory, now)).rejects.toThrow('Log maintenance could not process')
  expect(await readFile(source, 'utf8')).toBe(log)
  expect((await readdir(directory)).sort()).toEqual([file, `${file}.tar.gz`].sort())

  await rmdir(archive)
  expect(await maintainLogs(directory, now)).toEqual({ archived: 1, expired: 0 })
  expect(await readdir(directory)).toEqual([`${file}.tar.gz`])
})

test('runs log maintenance on startup and daily without continuing after shutdown', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  vi.setSystemTime(new Date('2026-01-30T23:59:00Z'))
  const run = vi.fn(async () => {})
  const onError = vi.fn()
  const stop = scheduleLogMaintenance(run, onError)
  try {
    expect(run).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(6 * 60_000)
    expect(run).toHaveBeenCalledTimes(2)
    expect(onError).not.toHaveBeenCalled()
  } finally {
    await stop()
  }
  await vi.advanceTimersByTimeAsync(24 * 60 * 60_000)
  expect(run).toHaveBeenCalledTimes(2)
})
