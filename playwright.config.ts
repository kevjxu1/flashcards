import { resolve } from 'node:path'
import { defineConfig } from '@playwright/test'

const apiPort = '59300'
const webPort = '59301'
const baseURL = `http://127.0.0.1:${webPort}`
const data = resolve(import.meta.dirname, 'test-results', 'local-checkpoint')

export default defineConfig({
  testDir: 'e2e',
  use: {
    baseURL,
    channel: process.env.PLAYWRIGHT_CHANNEL,
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'npm run dev',
    url: `${baseURL}/api/health`,
    reuseExistingServer: false,
    env: {
      API_PORT: apiPort,
      WEB_PORT: webPort,
      DATABASE_PATH: resolve(data, 'flashcards.sqlite'),
      LOG_DIR: resolve(data, 'logs'),
    },
  },
})
