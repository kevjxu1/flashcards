# Flashcards

A flashcard library and study app. A React/Vite client talks to a TypeScript/Fastify API. Locally it runs on SQLite with a built-in demo account; hosted, it runs on PostgreSQL with Google sign-in.

## Modes

One codebase runs in three modes, chosen by `APP_MODE`:

| | `debug` | `ppe` | `production` |
| --- | --- | --- | --- |
| Purpose | Local development and tests | Pre-production environment | Public site |
| Database | SQLite file | PostgreSQL | PostgreSQL |
| Signed-in user | Fixed demo account | Google sign-in | Google sign-in |
| Listens on | Loopback only | `HOST` (default `0.0.0.0`) | `HOST` (default `0.0.0.0`) |
| Client served by | Vite dev server | The API | The API |
| Extras | | "PPE" banner, optional `ALLOWED_EMAILS` | |

`ppe` and `production` share one code path and differ only in their configuration. If `APP_MODE` is not set the server runs as `production`, so a missing setting fails closed instead of opening a local-only mode.

## Run locally (debug mode)

With **Node.js 24 LTS** and npm, run these commands from the project directory:

```console
npm ci
npm run dev
```

Open **http://127.0.0.1:5173**. Vite proxies API requests to `127.0.0.1:3000`, and both bind only to loopback. `npm run dev` sets `APP_MODE=debug`, which uses a fixed demo account; never expose debug mode to other devices or the internet. The server refuses to start in debug mode if `NODE_ENV=production` or `HOST` is not a loopback address.

Create a deck group, create a deck, and add cards. **Study deck** loads a fresh snapshot in creation order. Draw cards and flip them, or shuffle the cards not yet drawn, without contacting the API. A drawn card shows its front first, or its back first when **Show back first** is ticked (the option affects only cards drawn afterwards), and **Flip card** turns it over as many times as you like. **Shuffle remaining** is disabled once the remaining cards have been shuffled in the current pass. **Restart pass** repeats the previous order, including any shuffle, as a new pass and turns **Shuffle remaining** back on; exiting or refreshing ends the session and the next one starts front-first.

## Export and import a deck

**Export deck**, in the deck editor, downloads the deck as `<deck name>.flashcards.json`: UTF-8 JSON with the deck name and both sides of every card, in deck order.

```json
{
  "format": "flashcards-deck",
  "version": 1,
  "name": "Greetings",
  "cards": [{ "front": "Xin chào", "back": "Hello" }]
}
```

**Import a deck from a file**, under **Create deck** in the open group, adds the file as a new deck in that group and opens it. It never changes an existing deck, so importing the same file twice gives two decks with the same name. The deck and all its cards are saved together or not at all: a file is refused, with the reason shown, if it is not a deck file of version 1, is over 5 MB, breaks one of the limits below, or has a blank name or card side. Extra fields in the file are ignored. Imports are limited to 10 per minute.

## Limits

| Limit | Maximum |
| --- | ---: |
| Decks per user, across all groups | 1,000 |
| Cards per deck | 200 |
| Characters per card side | 500 |
| Characters in a group or deck name | 120 |

The server enforces these and the app shows the reason when it refuses something. An emoji counts as one character. Data saved before a limit existed is kept: it can still be studied, exported and deleted, but nothing can be added past a limit, and editing a long card means shortening both sides. An exported deck that is over a limit cannot be imported again.

## Configuration

Settings are environment variables. The server prints every missing or invalid variable by name and exits; it never prints their values.

| Variable | Modes | Default | Purpose |
| --- | --- | --- | --- |
| `APP_MODE` | all | `production` | `debug`, `ppe`, or `production` |
| `API_PORT` | all | `3000` | Port the API listens on |
| `HOST` | all | `127.0.0.1` in debug, `0.0.0.0` otherwise | Address the API listens on |
| `LOG_DIR` | all | `.local/logs` | Server JSON log files and archives |
| `WEB_PORT` | debug | `5173` | Vite dev server port, allowed as a browser origin |
| `DATABASE_PATH` | debug | `.local/flashcards.sqlite` | SQLite file |
| `DATABASE_URL` | ppe, production | required | PostgreSQL URL, e.g. `postgres://user:password@host/db?sslmode=verify-full` |
| `PUBLIC_BASE_URL` | ppe, production | required | Public origin, e.g. `https://flashcards.example.com`. Sets the allowed host and origin, the cookie `Secure` flag, and the sign-in redirect URI. Must be https, except `http` for localhost |
| `GOOGLE_CLIENT_ID` | ppe, production | required | Google OAuth client ID |
| `GOOGLE_CLIENT_SECRET` | ppe, production | required | Google OAuth client secret |
| `COOKIE_SECRET` | ppe, production | required | At least 32 characters. Signs session cookies. Comma-separated values rotate: the first signs, all verify, so keep the old one for the 7-day session lifetime |
| `ALLOWED_EMAILS` | ppe, production | unset | Comma-separated. When set, only these verified Google emails can sign in. Intended for keeping a PPE site private |
| `TRUST_PROXY` | ppe, production | `true` | Trust `X-Forwarded-*` headers from a reverse proxy; set `false` when the API is exposed directly |
| `STATIC_DIR` | ppe, production | `apps/web/dist` | Built client files |

Relative paths resolve from the project directory. No setting is specific to any cloud provider.

## Google sign-in

Create an OAuth client of type **Web application** in the Google Cloud console, and add `<PUBLIC_BASE_URL>/api/auth/google/callback` as an authorized redirect URI. Use a separate client for each environment. Users are identified by Google's stable account id, and only accounts with a verified email can sign in.

## Run hosted mode

```console
npm ci
npm run build
node apps/api/dist/main.js
```

Set the variables above first. The API serves the built client, so one process answers the whole site. It runs migrations at startup; PostgreSQL migrations take a database lock, so several instances can start together. A `Dockerfile` is included and starts the same command. Nothing in the app depends on Azure.

Probes: `GET /api/health` reports that the process is up, and `GET /api/ready` also checks the database and returns `503` when it is unreachable. Both skip the host check, because platform probes use the instance address.

## Server logs

The server writes JSON lines to `LOG_DIR` in files named for the UTC day and process. Logs stay plain for UTC ages 0-6 days, are archived as `.tar.gz` from age 7, and expire at age 30. Maintenance runs on startup and daily while the API is up; the next run catches up after downtime. To run it separately, for example as a scheduled job, use `npm run logs:maintain` from source or `node apps/api/dist/maintain-logs.js` from a build. It needs only `LOG_DIR`.

## Database

Debug mode uses SQLite (`apps/api/src/data/sqlite.ts`); hosted modes use PostgreSQL (`apps/api/src/data/postgres.ts`). Each driver loads only when its mode needs it, so a hosted install can skip the SQLite native module. Repositories and migrations use Kysely and keep driver-specific operations out of the routes and client. Name each migration in `apps/api/src/data/database.ts` with its UTC creation time as `YYYYMMDDHHmm`; migrations run in name order. The app is not deployed yet, so schema changes currently edit the initial migration. Once any shared database exists, add a new migration instead, because a migration that has already run is never run again.

## Checks

```console
npm run lint
npm run typecheck
npm test
npm run build
npx playwright install chromium
npm run test:e2e
```

`npm test` runs the repository tests against SQLite and a temporary PostgreSQL started by the `embedded-postgres` package. To use your own server instead, set `TEST_DATABASE_URL` to an admin URL that may create databases.

`npm run test:e2e` checks the full workflow in debug mode. It starts its own servers on ports 59300 and 59301 with an isolated database and log directory under `test-results`, and must start from an empty `test-results`. Set `PLAYWRIGHT_CHANNEL=chrome` to use an installed Chrome for the browser check.
