# Flashcards

A localhost flashcard library and study app. The React/Vite client uses a TypeScript/Fastify API backed by a local SQLite file.

## Run locally

With **Node.js 24 LTS** and npm, run these commands from the project directory:

```console
npm ci
npm run dev
```

Open **http://127.0.0.1:5173**. Vite proxies API requests to `127.0.0.1:3000`. Both services bind only to loopback. The server selects a fixed demo account; do not expose this checkpoint to other devices or the internet.

Create a deck group, create a deck, and add cards. **Study deck** loads a fresh snapshot in creation order. Draw cards and flip them, or shuffle the cards not yet drawn, without contacting the API. **Restart pass** repeats the previous order; exiting or refreshing ends the session.

| Environment variable | Default | Purpose |
| --- | --- | --- |
| `WEB_PORT` | `5173` | Browser development server port |
| `API_PORT` | `3000` | Local API port |
| `DATABASE_PATH` | `.local\flashcards.sqlite` | Persistent SQLite database |
| `LOG_DIR` | `.local\logs` | Server JSON log files and archives |

Relative data paths are resolved from the project directory. The first run creates the database and seeds the demo account. Keep `.local` to retain data across restarts. Use separate data and log paths for other local instances. If needed, set variables in the shell before starting, e.g. `$env:WEB_PORT = '5174'` in PowerShell.

## Server logs

The server writes JSON lines to `LOG_DIR` in files named for the UTC day and process. Logs stay plain for UTC ages 0-6 days, are archived as `.tar.gz` from age 7, and expire at age 30. Maintenance runs on startup and daily while the API is up; the next run catches up after downtime. With the API stopped, run `npm run logs:maintain` to perform maintenance manually.

## Checks

```console
npm run lint
npm run typecheck
npm test
npm run build
npx playwright install chromium
npm run test:e2e
```

To use an installed Chrome instead of downloading Chromium, set `PLAYWRIGHT_CHANNEL=chrome` before the browser test. The test starts its own servers on ports 59300 and 59301 and uses an isolated database and log directory under `test-results`.

SQLite setup lives in `apps\api\src\data\sqlite.ts`. Repositories and migrations use Kysely and keep driver-specific operations out of the routes and client. Name each migration in `apps\api\src\data\database.ts` with its UTC creation time as `YYYYMMDDHHmm`; Kysely applies them in name order. A future PostgreSQL deployment needs a PostgreSQL dialect, migration and repository verification, and a separate data transfer. Azure, Google sign-in, and import/export are outside this checkpoint.
