// Starts the built server in PPE mode against a real PostgreSQL and checks it end to end, including in Chrome.
// Google itself cannot be reached from here, so a signed session is created directly for the signed-in checks.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import cookie from '@fastify/cookie'
import { chromium, expect } from '@playwright/test'
import { openPostgres } from '../apps/api/src/data/postgres.js'
import { createRepository } from '../apps/api/src/data/repository.js'
import { startTestPostgres } from '../apps/api/test/support/postgres.js'

const root = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
const port = 59320
const base = `http://127.0.0.1:${port}`
const cookieSecret = randomBytes(24).toString('hex')
const googleSecret = `smoke-${randomBytes(8).toString('hex')}`

let failed = 0
async function check(name: string, run: () => Promise<void>) {
  try {
    await run()
    console.log(`  ok    ${name}`)
  } catch (error) {
    failed++
    console.log(`  FAIL  ${name}\n        ${error instanceof Error ? error.message : String(error)}`)
  }
}

// fetch cannot override the Host header, so wrong-host checks use the lower-level client.
function getWithHost(path: string, host: string) {
  return new Promise<number>((resolveStatus, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path, headers: { host } }, (response) => {
      response.resume()
      resolveStatus(response.statusCode ?? 0)
    })
    req.once('error', reject)
    req.end()
  })
}

const postgres = await startTestPostgres()
const database = await postgres.createDatabase()
const logDir = await mkdtemp(join(tmpdir(), 'flashcards-smoke-logs-'))
const server = spawn(process.execPath, ['apps/api/dist/main.js'], {
  // SMOKE_APP_DIR points at a production-style install, such as the Docker runtime stage's file layout.
  cwd: process.env.SMOKE_APP_DIR ?? root,
  env: {
    ...process.env,
    APP_MODE: 'ppe',
    API_PORT: String(port),
    HOST: '127.0.0.1',
    PUBLIC_BASE_URL: base,
    DATABASE_URL: database.url,
    GOOGLE_CLIENT_ID: 'smoke-client-id',
    GOOGLE_CLIENT_SECRET: googleSecret,
    COOKIE_SECRET: cookieSecret,
    ALLOWED_EMAILS: 'smoke@example.com',
    TRUST_PROXY: 'false',
    LOG_DIR: logDir,
  },
  stdio: ['ignore', 'pipe', 'pipe'],
})
let output = ''
server.stdout.on('data', (chunk: Buffer) => { output += chunk.toString() })
server.stderr.on('data', (chunk: Buffer) => { output += chunk.toString() })
const exited = new Promise<void>((resolveExit) => server.once('exit', () => resolveExit()))

let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined
try {
  for (let attempt = 0; ; attempt++) {
    if (server.exitCode !== null) throw new Error(`The server exited early:\n${output}`)
    if (await fetch(`${base}/api/ready`).then((response) => response.ok, () => false)) break
    if (attempt > 120) throw new Error(`The server did not become ready:\n${output}`)
    await new Promise((resolveWait) => setTimeout(resolveWait, 250))
  }
  console.log('Server checks')

  await check('probes answer, and the database was migrated', async () => {
    assert.deepEqual(await (await fetch(`${base}/api/health`)).json(), { status: 'ok' })
    assert.deepEqual(await (await fetch(`${base}/api/ready`)).json(), { status: 'ready' })
    assert.equal(await getWithHost('/api/ready', '10.0.0.7:3000'), 200)
  })
  await check('serves the app shell with security headers', async () => {
    const response = await fetch(`${base}/`)
    assert.equal(response.status, 200)
    assert.match(await response.text(), /<div id="root">/)
    assert.match(response.headers.get('content-security-policy') ?? '', /default-src 'self'/)
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
    assert.equal(response.headers.get('cache-control'), 'no-cache')
    assert.equal(response.headers.get('strict-transport-security'), null)
  })
  await check('signed-out callers get 401 and no user', async () => {
    assert.equal((await fetch(`${base}/api/groups`)).status, 401)
    assert.deepEqual(await (await fetch(`${base}/api/auth/me`)).json(), { environment: 'ppe', user: null })
  })
  await check('rejects the wrong host and changes without an Origin', async () => {
    assert.equal(await getWithHost('/api/groups', 'evil.example'), 403)
    assert.equal((await fetch(`${base}/api/auth/logout`, { method: 'POST' })).status, 403)
  })
  await check('refuses a forged sign-in callback', async () => {
    const response = await fetch(`${base}/api/auth/google/callback?code=x&state=y`, { redirect: 'manual' })
    assert.equal(response.status, 302)
    assert.equal(response.headers.get('location'), '/?error=sign_in_failed')
  })
  await check('sends sign-in to Google with PKCE, state, and the right redirect', async () => {
    const response = await fetch(`${base}/api/auth/google/login`, { redirect: 'manual' })
    const location = response.headers.get('location') ?? ''
    if (location.startsWith('/?error=')) {
      console.log('        skipped: Google sign-in discovery was not reachable from here')
      return
    }
    const url = new URL(location)
    assert.equal(url.origin, 'https://accounts.google.com')
    assert.equal(url.searchParams.get('client_id'), 'smoke-client-id')
    assert.equal(url.searchParams.get('redirect_uri'), `${base}/api/auth/google/callback`)
    assert.equal(url.searchParams.get('response_type'), 'code')
    assert.equal(url.searchParams.get('code_challenge_method'), 'S256')
    for (const name of ['state', 'nonce', 'code_challenge']) assert.ok(url.searchParams.get(name), name)
    assert.match(url.searchParams.get('scope') ?? '', /openid.*email/)
    assert.ok(response.headers.getSetCookie().some((line) => line.startsWith('fc_login=') && /HttpOnly/i.test(line)))
  })

  console.log('Browser checks')
  browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL })
  const context = await browser.newContext({ baseURL: base })
  const page = await context.newPage()
  const problems: string[] = []
  page.on('console', (message) => { if (message.type() === 'error') problems.push(message.text()) })
  page.on('pageerror', (error) => problems.push(error.message))

  await check('shows the PPE sign-in page, a clear error, and keeps deep links working', async () => {
    await page.goto('/')
    await expect(page.getByRole('heading', { name: 'Sign in to your flashcards' })).toBeVisible()
    await expect(page.getByText('PPE', { exact: true })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Sign in with Google' }))
      .toHaveAttribute('href', '/api/auth/google/login?returnTo=%2F')
    await page.goto('/?error=not_allowed')
    await expect(page.getByRole('alert')).toContainText("isn't allowed in this environment")
    expect(new URL(page.url()).search).toBe('')
    await page.goto('/groups/some/deep/link')
    await expect(page.getByRole('heading', { name: 'Sign in to your flashcards' })).toBeVisible()
  })

  await check('works signed in on PostgreSQL, then signs out', async () => {
    const db = openPostgres(database.url, () => {})
    const userId = await createRepository(db).upsertGoogleUser({
      sub: 'smoke-sub', email: 'smoke@example.com', name: 'Smoke Tester',
    })
    await db.destroy()
    const session = cookie.sign(`${userId}.${Math.floor(Date.now() / 1000) + 3600}`, cookieSecret)
    await context.addCookies([{ name: 'fc_session', value: session, url: base, httpOnly: true, sameSite: 'Lax' }])

    await page.goto('/')
    await expect(page.getByText('smoke@example.com')).toBeVisible()
    await page.getByLabel('Group name').fill('Smoke group')
    await page.getByRole('button', { name: 'Create group' }).click()
    await page.getByLabel('Deck name').fill('Smoke deck')
    await page.getByRole('button', { name: 'Create deck' }).click()
    const editor = page.getByRole('region', { name: 'Deck editor' })
    await editor.getByRole('button', { name: 'Add card' }).click()
    await editor.getByLabel('Front content').fill('Xin ch\u00e0o \ud83d\udc4b')
    await editor.getByLabel('Back content').fill('Hello')
    await editor.getByRole('button', { name: 'Save card' }).click()
    await expect(editor.getByRole('listitem')).toHaveCount(1)
    await editor.getByRole('button', { name: 'Study deck' }).click()
    const study = page.getByRole('region', { name: 'Study session' })
    await study.getByRole('button', { name: 'Draw card' }).click()
    await expect(study.locator('.face')).toHaveText('Xin ch\u00e0o \ud83d\udc4b')
    await study.getByRole('button', { name: 'Flip card' }).click()
    await expect(study.locator('.face')).toHaveText('Hello')

    await page.reload()
    await expect(page.getByText('Smoke group')).toBeVisible()
    await page.getByRole('button', { name: 'Sign out' }).click()
    await expect(page.getByRole('heading', { name: 'Sign in to your flashcards' })).toBeVisible()
    assert.equal((await context.request.get('/api/groups')).status(), 401)
  })

  await check('the browser saw no console or page errors', async () => {
    assert.deepEqual(problems, [])
  })

  await check('server logs hold no secrets, addresses, or sign-in codes', async () => {
    await new Promise((resolveWait) => setTimeout(resolveWait, 500))
    const files = (await readdir(logDir)).filter((name) => name.endsWith('.jsonl'))
    const logs = (await Promise.all(files.map((name) => readFile(join(logDir, name), 'utf8')))).join('')
    assert.ok(logs.includes('"route":"/api/groups"'), 'expected request logs')
    for (const secret of [googleSecret, cookieSecret, 'smoke@example.com', 'Smoke Tester', 'code=x', 'fc_session']) {
      assert.ok(!logs.includes(secret), `logs contain ${secret}`)
    }
  })
} catch (error) {
  failed++
  console.log(error instanceof Error ? error.message : String(error))
} finally {
  await browser?.close()
  server.kill()
  await Promise.race([exited, new Promise((resolveWait) => setTimeout(resolveWait, 5000))])
  await database.drop().catch(() => undefined)
  await postgres.stop().catch(() => undefined)
  await rm(logDir, { recursive: true, force: true })
}

console.log(failed ? `\n${failed} check(s) failed.` : '\nAll checks passed.')
process.exitCode = failed ? 1 : 0
