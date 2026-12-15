# Ticketing

A minimal ticketing platform scaffold: a Fastify modular monolith and a Next.js starter. Business features will be added incrementally. The API includes event discovery and reserved-seat inventory; booking creation is a validation-only scaffold.

## Requirements

- Node.js **24.15.0** (see `.nvmrc`; use `nvm install && nvm use` if using nvm).
- pnpm **10.33.2** (`npm install --global pnpm@10.33.2`, or use your package manager version manager).
- Docker Engine / Docker Desktop with Docker Compose v2 or later, running.

## First-time setup

Run from the repository root:

```sh
cp .env.example .env
cp apps/api/.env.example apps/api/.env
pnpm install --frozen-lockfile
pnpm db:up
pnpm db:migrate
pnpm db:seed
pnpm dev
```

`pnpm db:up` waits for PostgreSQL's health check. `pnpm dev` starts both host applications through Turborepo:

- Frontend: <http://127.0.0.1:3000>
- API liveness: <http://127.0.0.1:3101/health/live>
- API readiness: <http://127.0.0.1:3101/health/ready>

The frontend renders a static starter page and does not need an API URL or secrets. The backend loads `apps/api/.env`; Compose loads the root `.env`. Both files are ignored by Git. Example credentials are for local development only. Do not put real credentials in tracked files.

PostgreSQL is bound to loopback port **5434**, with persistent data in a Compose-managed named volume. If changing `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`, or `POSTGRES_PORT` in `.env`, update `DATABASE_URL` in `apps/api/.env` as well. URL-encode special characters in credentials. PostgreSQL initialization settings only take effect on an empty volume; use the reset procedure to recreate an existing local database.

The API defaults to `HOST=127.0.0.1` and `PORT=3101`. Environment variables exported in the shell override values loaded from `.env`. Next.js uses port 3000; to override it, run `pnpm --filter @ticketing/web dev --port 3100`. Another worktree must use distinct app/database ports and a distinct Compose project name (set `COMPOSE_PROJECT_NAME` in its root `.env`). Resources are not isolated automatically.

## Workspace layout

- `apps/api/src/app.ts`: Fastify app construction and health routes; no listening port opened during tests.
- `apps/api/src/server.ts`: configuration, listening, signal handling, and shutdown.
- `apps/api/src/db`: PostgreSQL pool, Drizzle connection, domain schema, and development seed.
- `apps/api/test`: health/configuration unit tests and PostgreSQL-backed endpoint integration tests using Node's test runner and Fastify injection.
- `apps/web/app`: minimal Next.js App Router page and layout.

pnpm manages workspace dependencies and the lockfile. Turborepo orchestrates development, builds, type checking, and tests. Biome checks source files from one root configuration. The API uses `tsx` for development and `tsc` for production compilation and separate type checking.

## Database schema and migrations

Drizzle uses the `pg` connection pool. Readiness runs `select 1` through Drizzle, returning HTTP 200 on success and HTTP 503 on failure. Connection and query timeouts are two seconds each. Liveness always returns HTTP 200 while the process is serving. Closing the app closes the pool.

The schema in `apps/api/src/db/schema.ts` defines venues, events, performers, ordered event-performer associations, users, and tickets. Every event has one venue. Each ticket identifies a seat by section, row, and seat number; a database constraint prevents duplicate seats within an event. Prices are nonnegative integer minor units, and currencies are three uppercase letters. Performer positions are nonnegative and unique within an event. Start timestamps use timezone-aware millisecond precision so database ordering and cursor serialization agree.

Use tracked migrations for schema changes:

1. Update `apps/api/src/db/schema.ts`.
2. Run `pnpm db:generate` from the root.
3. Review and include generated SQL and metadata in `apps/api/drizzle/`.
4. Run `pnpm db:migrate` with PostgreSQL running.

These commands load `apps/api/.env` through `apps/api/drizzle.config.ts`. Migrations never run on server startup. Avoid `drizzle-kit push` for the tracked workflow.

### Development seed

After migrations, run `pnpm db:seed`. It loads `apps/api/.env` and inserts one development user (`dev@example.test`), two venues, three performers, fifteen events in January 2027, and sixty available tickets. Several events share a start time to exercise pagination. Fixed identifiers and conflict-safe inserts make the seed repeatable without deleting or overwriting existing records. It runs in one transaction and refuses `NODE_ENV=production`; only run it against your development database. Authentication and reservations are outside this feature.

Example seeded event ID: `00000004-0000-4000-8000-000000000001`.

## Interactive API documentation

With the API running, open <http://127.0.0.1:3001/docs> for Swagger UI. Expand an operation to inspect parameters, validation constraints, response schemas and status codes. Use **Try it out**, enter parameters or a JSON body, then **Execute** to send a request to the running API. Event queries require a migrated database; run the development seed for sample data.

The OpenAPI JSON document is available at <http://127.0.0.1:3001/docs/json> for API clients and tooling. It is generated from the route schemas at startup. Both documentation endpoints work without a database connection. If you change the API port, use that port for these URLs too.

Search documentation describes cursor pagination and filter rules. Booking creation is explicitly unimplemented: valid scaffold requests return **501**, and do not create bookings or reserve seats.

## Event API

### Event details

`GET /events/{eventId}` returns `{ id, name, description, startsAt, venue, performers, tickets }`:

- `startsAt` is an ISO timestamp in UTC.
- `venue` contains `id`, `name`, `address`, `city`, and `country`.
- `performers` contains `{ id, name, position }`, ordered by position ascending.
- `tickets` contains `{ id, section, row, seatNumber, price, currency, availability }`. Seat labels are strings and prices are integer minor units (for example, `7500` UYU represents UYU 75.00). Availability is currently always `"available"` because reservations do not exist. It is not a transactional booking guarantee.

Unknown UUIDs return `404`; malformed event IDs return `400`.

### Search

```http
GET /events/search?keyword=aurora&start=2027-01-01T00:00:00Z&end=2027-02-01T00:00:00Z&pageSize=10
```

All parameters are optional. The response is `{ items, nextCursor }`. Items contain `{ id, name, startsAt, venue }` and exclude individual tickets. Search matches literal substrings of event or performer names case-insensitively, trims surrounding keyword whitespace, and returns each event once. An omitted or blank keyword matches all events.

`start` is inclusive and `end` exclusive; both accept RFC 3339 date-time strings with a timezone. When both are present, `start` must precede `end`. URL-encode timezone plus signs as `%2B`. Invalid dates, repeated or unknown parameters, and invalid page sizes return `400`.

Results sort by `startsAt ASC, id ASC`. Page size defaults to 10 and accepts integers from 1 to 50. Supply the returned opaque `nextCursor` as `cursor` for the next page, keeping keyword and date filters the same. Page size may change between pages. Malformed cursors or cursors with different filters return `400`. `nextCursor` is `null` when no more results exist, including empty results. Cursors contain both ordering values and normalized filters; they are encoded continuation tokens, not authentication credentials. Pagination reads current data and does not provide a snapshot across requests.

### Booking scaffold

```http
POST /bookings/{eventId}
Content-Type: application/json

{"ticketIds":["00000005-0000-4000-8000-000000000011"]}
```

A valid UUID path and an object containing only `ticketIds: string[]` return `501` with `{ "message": "Booking creation is not implemented" }`. Empty arrays and arbitrary string IDs satisfy this shape-only contract. Missing fields, extra fields, non-array values, and non-string entries return `400`; values are not coerced. No event/ticket existence checks, reservations, booking writes, holds, payments, or confirmations occur.

## API logging

The production API writes newline-delimited JSON to stdout using the existing
Fastify/Pino logging foundation. Each request receives a new server-generated
UUID, returned in the `x-request-id` response header and included as `reqId` in
its request logs. Incoming request IDs are ignored. Tests disable logging unless
an explicit logger is supplied.

Completed requests emit one `request.completed` record with:

| Field           | Meaning                                                                       |
| --------------- | ----------------------------------------------------------------------------- |
| `reqId`         | Request identifier matching the response header                               |
| `method`        | HTTP method                                                                   |
| `route`         | Route template, such as `/events/:eventId`; `unmatched` for unknown routes    |
| `statusCode`    | Final HTTP response status                                                    |
| `durationMs`    | Total request duration in milliseconds                                        |
| `event`         | Stable event name for filtering                                               |
| `level`, `time` | Pino severity (30 info, 40 warn, 50 error) and Unix timestamp in milliseconds |

Successful liveness and readiness checks emit no routine request logs. Failed
readiness checks emit `database.readiness_failed` at warn level and a completion
record with status 503. Other completion records use info, or warn for 5xx.
Validation failures and not-found responses remain visible as 400/404 completion
records without exception logs. Unexpected exceptions emit one `request.failed`
error record in addition to their completion record. A returned 501 booking
scaffold response is not an unexpected exception.

Exceptions are serialized as `err.type`, `err.stack` (stack frames), and a nested
`err.cause` chain. Exception messages and arbitrary properties are deliberately
omitted: database/SQL errors can embed credentials, statements, and parameter
values in those fields. Logs omit raw URLs, query values, headers, cookies,
authorization, and request bodies by default. Application log messages should
remain static; do not interpolate user data or credentials into them.

Startup/shutdown use `server.started`, `server.stopping`, `server.stopped`,
`server.startup_failed`, and `server.shutdown_failed`. Background PostgreSQL pool
errors emit `database.pool_failed` even without an active request; these records
have no `reqId`.

To investigate a request, copy its response `x-request-id` and filter captured
JSON logs for the same `reqId`. Inspect the completion route/status/duration,
then any `request.failed` or `database.readiness_failed` record with that ID.
For example, if stdout was captured to `api.log`:

```sh
rg '"reqId":"REPLACE_WITH_RESPONSE_REQUEST_ID"' api.log
```

Request/response bodies and HTTP status behavior remain unchanged. Aggregated
metrics, distributed tracing, dashboards, and SQL logging are outside this iteration.

## Verification

```sh
pnpm lint
pnpm format:check
pnpm typecheck
pnpm test
pnpm build
```

These checks do not need a running database. Unit tests also verify Swagger UI assets, generated OpenAPI coverage, request/response contracts and booking scaffold behavior without PostgreSQL. Unit tests exercise liveness, readiness success/failure/recovery, response privacy, pool cleanup, configuration, request logging/correlation, sensitive-data exclusion, and server lifecycle logging. Type checking generates Next.js route types, including on a fresh checkout. `pnpm format` formats files; `pnpm check` checks formatting, lint, and imports together.

Integration tests require an explicitly selected **dedicated, empty test database**. They apply tracked migrations and run the seed twice, then verify endpoint behavior, cursor pagination, date boundaries, validation, seed repeatability, and relational constraints. They never reset or truncate data, so use a fresh test database per run. From the root:

```sh
TEST_DATABASE_URL=postgresql://USER:PASSWORD@127.0.0.1:TEST_PORT/ticketing_test pnpm test:integration
```

Keep this database separate from development and other worktrees. The integration command fails when `TEST_DATABASE_URL` is missing; it never falls back to `DATABASE_URL`.

For a real database smoke test, with `pnpm dev` running:

```sh
curl --fail http://127.0.0.1:3000
curl --fail http://127.0.0.1:3101/health/live
curl --fail http://127.0.0.1:3101/health/ready
# Stop only this project's database; readiness must return 503, liveness 200.
docker compose stop postgres
curl -i http://127.0.0.1:3101/health/ready
curl --fail http://127.0.0.1:3101/health/live
pnpm db:up
curl --fail http://127.0.0.1:3101/health/ready
```

After building, production processes can be run separately on the host with `pnpm --filter @ticketing/api start` and `pnpm --filter @ticketing/web start`.

## Shutdown and database reset

Stop host applications with Ctrl+C. The API drains requests and closes its database pool. Stop and remove this project's containers and network while retaining data:

```sh
pnpm db:down
```

To **delete all local database data** for the current Compose project and start fresh:

```sh
docker compose down --volumes
pnpm db:up
pnpm db:migrate
```

Select the correct Compose project before running reset commands. Never reset a database or volume belonging to another worktree.
