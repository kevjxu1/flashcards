# Flashcards app plan

Build a text-only web app with a TypeScript API running on Node.js LTS and Fastify, using `pg` to connect to PostgreSQL. Load a deck when study begins, then draw and flip cards in the browser. Studying never modifies the saved deck.

## Core requirements

### Organize and edit decks

- Users can create and list deck groups. Each deck belongs to exactly one group owned by the user. For example, the `Vietnamese` group can contain `Greetings`, `Numbers`, and `Food` decks.
- Users can create, list, open, and delete decks. Confirm deck deletion and remove the deck and its cards in the same database transaction. Deck renaming, moving decks between groups, and deleting groups are outside the MVP.
- Users can create, view, update, and delete cards in a deck. Each card has text on the front and back.
- Store users, groups, decks, and cards in PostgreSQL. Use foreign keys to enforce their relationships, index the lookups used to load groups, decks, and cards, and check ownership on every API operation.

### Study a deck

- Start a session with a snapshot of the saved deck, ordered by creation time. The browser holds a queue of the undrawn cards.
- Drawing removes the first card from the session queue and shows one side of it. By default that is the front, and **Show back first** makes it the back; changing the option affects only cards drawn afterwards, and each new study session starts front-first. Flipping the drawn card turns it over to the other side, as many times as wanted.
- A card cannot be drawn twice in one pass. When the queue is empty, keep the last drawn card flippable and let the user explicitly start another pass. If the deck has no cards, show an empty state.
- Refreshing ends the session. Saved edits take effect the next time the user starts a session, not midway through the current one. Both sides are downloaded at the start, so the back is hidden in the UI, not inaccessible to the browser.

## Additional features

- **Google sign-in:** Users can create and access an account using an existing Google account via standard OpenID Connect. Ship sign-in with the first cloud release so users can access only their own decks.
- **Export a deck:** Download a versioned UTF-8 JSON file containing the deck name and its cards, including both sides. The file is `{ "format": "flashcards-deck", "version": 1, "name", "cards": [{ "front", "back" }] }` with the cards in deck order and no ids or timestamps, named `<deck name>.flashcards.json`.
- **Import a deck:** Upload a JSON file and select an owned destination group. Validate the file size, format version, card count, and content before saving. Create a new deck rather than overwriting one, and reject invalid files without saving a partial deck. Accept at most 5 MB per file, within the quotas below. Keep the file's deck name even if the group already has a deck with that name. Save the deck and its cards in one transaction, limit imports to 10 per minute, and refuse signed-out callers before the upload is read.
- **Quotas:** At most 1,000 decks per user across all groups, 200 cards per deck, and 500 characters per card side. Enforce them on the server, including under simultaneous requests. Keep data that is already over a limit, and block only new additions.

## Scale estimation

| Metric | Estimate |
| --- | ---: |
| Total users | 100,000 |
| Daily active users (DAU) | 10,000 |
| Saved decks | 100,000 users x 10 decks per user = 1 million |
| Saved cards | 1 million decks x 100 cards per deck = 100 million |
| Draws per active user | 2 hours at one draw every 2 seconds = 3,600 per day |
| Total draws | 10,000 x 3,600 = 36 million per day |
| Average draw rate across a full day | About 417 per second |
| Draw rate if all active users study at once | 5,000 per second |
| Raw card text at 1 KB per card, both sides combined | About 100 GB, excluding database overhead, indexes, and backups |

A pass through 100 cards takes about 3 minutes and 20 seconds at that pace. This implies 36 passes per active user per day, or 360,000 deck fetches per day if every pass downloads the deck again. Treat this as a load-test scenario, not a usage forecast. Repeat passes can reuse the loaded snapshot.

Draws and flips do not call the API. Size the backend for bursts of deck fetches, edits, and imports. Measure storage with representative card text and indexes rather than allocating only the raw text estimate.

## Azure hosting

Start in one Azure region. Keep Azure-specific settings in the deployment configuration, not in the app.

| Azure resource | Role |
| --- | --- |
| Azure Container Apps environment and one Container App | Run the frontend and API in a single standard container behind one HTTPS origin. Use the Consumption workload profile and keep one replica warm in production if cold starts matter. |
| Azure Database for PostgreSQL Flexible Server | Store app data in one primary database server to start. Use a standard PostgreSQL driver over TLS. Automated backups and point-in-time restore are built in. |
| Azure Virtual Network and Private DNS zone | For production, place the Container Apps environment and PostgreSQL in separate subnets in the same VNet. Link the private DNS zone to that VNet. Keep PostgreSQL private and expose only the app over HTTPS. |
| Azure Key Vault and a managed identity | Let the hosting platform inject database credentials and the Google client secret as environment variables. The app does not need an Azure SDK to read them. |
| Azure Storage account with a classic Azure Files share | Mount a private, persistent filesystem for server logs. Container-local storage is ephemeral and cannot reliably retain logs across restarts, redeployments, or scale-to-zero. |
| Scheduled Azure Container Apps Job | Run the daily log maintenance command on the same file share, even when the API is scaled to zero. |
| Azure Container Registry (optional) | Host private container images if an existing registry is not available. |

Skip Blob Storage, Redis, and Kubernetes for the MVP. JSON files can pass through the API without being retained, and the active study queue lives in the browser.

## Server log files

- Write one JSON event per line using Fastify's Pino logger and `rotating-file-stream.createStream()` for daily UTC rotation without built-in compression. Write to a configurable `LOG_DIR`. Name each file with its UTC log date and a per-process startup ID from the first write, so replicas never share a writable file and files left behind by a crash can still be aged out. Include request IDs, route templates, status codes, and latency. Do not log raw query strings, card contents, request bodies, credentials, or Google tokens.
- Count age from the original UTC log date in the filename. Keep logs uncompressed at ages 0-6 days, archive them as `.tar.gz` at age 7 days, and delete logs and archives at age 30 days. Compression does not reset retention.
- Run a single maintenance command shortly after UTC midnight. Use Node's `node:fs/promises` to delete expired files first, then use `tar.create()` with `gzip: true` to archive closed files from ages 7-29 days. Write the archive to a temporary file on the same filesystem, rename it into place on success, then remove the original. Make the command safe to retry and have each run catch up on missed dates.
- The app and maintenance command use standard filesystem APIs. Use a local directory in development and mount the persistent share at `LOG_DIR` in Azure.

## Delivery and acceptance checks

Build deck management and the complete study loop first. Include Google sign-in before the first cloud release, then add file round-tripping.

- Verify that no card repeats within a pass, studying leaves the saved deck unchanged, a card can be flipped any number of times (including the last card), Show back first affects only later draws, and Shuffle remaining is disabled once the remaining cards are shuffled in the current pass and turns back on at each Restart pass.
- Verify that users cannot access each other's decks and that deleting a deck removes its cards.
- Verify that export and re-import preserve Unicode text, and that failed imports leave no partial deck.
- Verify the 7-day compression and 30-day deletion boundaries, that a failed archive leaves the original intact, that the job catches up after a missed run, and that logs survive redeployment without collisions between replicas.
- Load-test bursts of deck fetches and imports with representative decks before choosing production capacity.
