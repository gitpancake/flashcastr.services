<p align="center">
  <img src="docs/banner.svg" alt="flashcastr.services: fetch a flash, store its image, cast it" width="100%">
</p>

<p align="center">
  <a href="https://github.com/gitpancake/flashcastr.services/actions/workflows/ci.yml"><img src="https://github.com/gitpancake/flashcastr.services/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI"></a>
  <a href="https://github.com/gitpancake/flashcastr.services/releases"><img src="https://img.shields.io/github/v/release/gitpancake/flashcastr.services?sort=semver&label=version" alt="version"></a>
  <img src="https://img.shields.io/badge/node-22-blue" alt="Node 22">
  <img src="https://img.shields.io/badge/licence-MIT-green" alt="MIT licence">
</p>

The backend for [Flashcastr](https://github.com/gitpancake/flashcastr). It finds new Space Invader flashes, stores their images, and casts them to Farcaster.

A "flash" is a photo a player takes of a street mosaic in the FlashInvaders game. This repo holds the five services that turn a flash into a cast, and the GraphQL API the web app reads.

- **Postgres is the queue.** Services hand work to each other through one `flash_jobs` table and `LISTEN`/`NOTIFY`. There is no message broker.
- **One repo, five services.** Three pipeline engines, a GraphQL API and an agent, sharing twelve small libraries.
- **No build step in development.** Everything runs from TypeScript source with `tsx`.
- **Plain SQL migrations.** No ORM. Merging a migration deploys it.
- **Safe to crash.** A job a dead worker held is picked up again when its lease runs out.

**Contents:** [Quick start](#quick-start) · [How it works](#how-it-works) · [Project layout](#project-layout) · [Local database](#local-database) · [Environment variables](#environment-variables) · [Tests](#tests) · [Releases](#releases) · [Deployment](#deployment)

## Quick start

You need Node 22.23.4 or newer (`.nvmrc` pins it) and Docker.

```sh
git clone https://github.com/gitpancake/flashcastr.services.git
cd flashcastr.services
npm install
```

Start Postgres and build its tables:

```sh
docker-compose up -d postgres
export DATABASE_URL=postgresql://flashcastr:flashcastr@localhost:5432/flashcastr
npm run migrate
```

Copy the env template and fill in the values for the service you want to run. See [Environment variables](#environment-variables).

```sh
cp .env.example .env
```

Run one service from source:

```sh
npx tsx --watch apps/api/src/main.ts
# GraphQL server ready at http://localhost:4000/graphql
```

A service stops at boot and names the variable if one it needs is missing.

To run Postgres and the three engines together in Docker, copy the template to `.env.local` instead and run `docker-compose up`. A service run with `tsx` reads `.env`. Docker Compose reads `.env.local`.

## How it works

```mermaid
flowchart LR
    game[Space Invaders API] --> flash[flash-engine]
    flash -->|"flash + pin job"| pg[(Postgres)]
    pg -->|"claim pin job"| image[image-engine]
    image -->|"image stored,<br/>cast job, NOTIFY"| pg
    pg -->|"claim cast job"| neynar[neynar-engine]
    neynar -->|"cast sent, NOTIFY"| pg
    neynar --> farcaster[Farcaster]
    pg -->|LISTEN| api[api]
    api -->|"GraphQL + subscriptions"| web[Web app]
```

1. `flash-engine` polls the Space Invaders API on a schedule. It writes each new flash to Postgres and adds a `pin` job in the same transaction.
2. `image-engine` claims `pin` jobs. It downloads the image and stores it. Then, in one transaction, it records where the image is, finishes the `pin` job, adds a `cast` job and sends `NOTIFY flash_stored`.
3. `neynar-engine` claims `cast` jobs. If the player has linked a Farcaster account, it casts the flash through Neynar. Then it finishes the job and sends `NOTIFY flash_casted`.
4. `api` listens on both channels and passes each event to GraphQL subscribers. It never talks to an engine directly.

A job is a row in `flash_jobs`. The row exists only while work is waiting. Claiming a job gives the worker a lease. If the worker dies, the lease runs out and another worker claims the job. A job that fails too many times stays in the table and is never claimed again, so you can look at it.

### Services

| Service | Job |
| --- | --- |
| `flash-engine` | Fetches flashes on a cron schedule, writes them to Postgres, adds `pin` jobs. |
| `image-engine` | Claims `pin` jobs, downloads each image and stores it, adds `cast` jobs. `IMAGE_STORE` picks the store: `pinata` (IPFS, the default) or `b2` (Backblaze B2, written to the `feed/` tier). |
| `neynar-engine` | Claims `cast` jobs and casts to Farcaster through the Neynar SDK. Before it publishes, it copies a B2 image from the `feed/` tier to the permanent `keep/` tier. A retry worker picks up failed casts. |
| `api` | The GraphQL API (Apollo Server 5), with WebSocket subscriptions fed by `LISTEN`/`NOTIFY`. `/i/:flash_id` redirects to a flash's image: the bucket is private, so the api makes a short-lived download token and sends a 302 to the tokened URL. |
| `agent-invaders` | A LangGraph agent for the @flashcastr account. It answers mentions and posts a daily digest. It has its own `CLAUDE.md`. |

One script is not a service:

| Script | Job |
| --- | --- |
| `npm run promote-keep-set` | A one-shot sweep. It copies images that should be kept from `feed/` or Pinata into the permanent `keep/` tier, and checks each object's SHA-256 before it marks the row `keep`. It is safe to run twice. `--dry-run` prints how many rows are waiting and writes nothing. `scripts/Dockerfile` bundles it as a container for a scheduled run. |

## Project layout

| Path | What is there |
| --- | --- |
| `apps/flash-engine/` | Fetch from the Space Invaders API, add `pin` jobs. |
| `apps/image-engine/` | Claim `pin` jobs, download and store images. |
| `apps/neynar-engine/` | Claim `cast` jobs, cast to Farcaster. |
| `apps/api/` | GraphQL API and subscriptions. |
| `apps/agent-invaders/` | The LangGraph agent. |
| `libs/shared-types/` | Flash and job payload types. |
| `libs/jobs/` | `JobWorker`, its error types, queue-depth metrics. |
| `libs/database/` | The Postgres pool, one class per table, and `pg_notify` helpers. |
| `libs/proxy/` | Proxy rotation for outgoing requests. |
| `libs/metrics/` | Prometheus registry and HTTP server. |
| `libs/config/` | Env var helpers. |
| `libs/health/` | Health check server. |
| `libs/logger/` | Structured logging. |
| `libs/crypto/` | AES-256-GCM, for signer keys. |
| `libs/resilience/` | `CircuitBreaker`. |
| `libs/runtime/` | `runService`: start, health, shutdown. |
| `libs/error-reporting/` | The only code that talks to Sentry. |
| `migrations/` | Plain SQL files, applied in order. |
| `scripts/` | `migrate.ts` and `promote-keep-set.ts`. |
| `docker-compose.yml` | Postgres and the three engines, for local runs. |

Libraries are imported as `@flashcastr/<name>` and resolved from source.

## Local database

The schema lives in `migrations/`. `npm run migrate` applies what is pending and records it in a `schema_migrations` table.

`0001_baseline.sql` is a `pg_dump --schema-only` of production. Every migration since has run there for real. So `npm run migrate` on an empty database rebuilds the production schema exactly.

Things to know:

- `npm run migrate` refuses to run without `DATABASE_URL`.
- Running it twice is safe. Applied migrations are skipped.
- `npm run migrate -- --baseline <file>` records every migration up to and including `<file>` as applied, without running its SQL. Use it to adopt a migration that describes a schema production already has. Later migrations stay pending for the next plain `npm run migrate`.
- `migrations/0002_drop_deleted.sql` explains the deploy order it needs: baseline, deploy the code, then run the real migration.

## Environment variables

`.env.example` lists every variable. The main ones, by service:

| Variable | Services | Description |
|----------|----------|-------------|
| `DATABASE_URL` | All (job-pipeline services) | Postgres connection string |
| `PROXY_LIST` | flash-engine, image-engine | Comma-separated proxy URLs |
| `CRON_SCHEDULE`, `OFF_PEAK_MIN_INTERVAL_MS` | flash-engine | Poll cadence |
| `IMAGE_STORE` | image-engine | `pinata` (default) or `b2` — which pinner writes new flashes. Defaults to `pinata`, so behavior is unchanged with no env changes; `b2` is dark/unused in production until a documented cockpit flip sets it on the service |
| `PINATA_JWT` | image-engine | Pinata API JWT for IPFS pinning; still required today since `IMAGE_STORE` defaults to `pinata` |
| `B2_S3_ENDPOINT`, `B2_REGION`, `B2_BUCKET`, `B2_KEY_ID`, `B2_APPLICATION_KEY`, `B2_PUBLIC_BASE` | image-engine | Backblaze B2 S3-compatible endpoint/region/bucket and the `feed/`-scoped pinning key pair, plus the base URL image-engine builds the `feed/` gateway URL from; only read when `IMAGE_STORE=b2` |
| `CONSUMER_CONCURRENCY`, `CONSUMER_RATE_LIMIT`, `CONSUMER_MAX_ATTEMPTS` | image-engine | `pin`-job worker concurrency/rate limit/max attempts |
| `API_PUBLIC_BASE` | image-engine, neynar-engine, api | Public base URL the api is reachable at; image-engine only requires it once a B2 tier is live, neynar-engine always requires it (both use it to build the `/i/:flash_id` image URL on their subscription events), api always reads it (defaults `http://localhost:4000`) to build that same URL |
| `NEYNAR_API_KEY` | neynar-engine, agent-invaders | Neynar API key for Farcaster |
| `SIGNER_ENCRYPTION_KEY` | neynar-engine | Hex key for decrypting signer UUIDs |
| `RETRY_INTERVAL_MS` | neynar-engine | Failed-cast retry worker interval |
| `CAST_JOB_CONCURRENCY`, `CAST_JOB_LEASE_MS`, `CAST_JOB_MAX_ATTEMPTS`, `CAST_JOB_POLL_INTERVAL_MS` | neynar-engine | `cast`-job worker tuning |
| `B2_S3_ENDPOINT`, `B2_REGION`, `B2_BUCKET`, `B2_PROMOTE_KEY_ID`, `B2_PROMOTE_KEY` | neynar-engine | Reused (endpoint/region/bucket) plus a separate promote-scoped key pair for the feed-to-keep promotion `neynar-engine` does before publishing a cast; unset (optional) until a flash actually reaches `image_tier='feed'` |
| `B2_S3_ENDPOINT`, `B2_REGION`, `B2_BUCKET`, `B2_PROMOTE_KEY_ID`, `B2_PROMOTE_KEY` | `promote-keep-set` script | Same B2 bucket, and the promote key pair — never the image-engine key, which is confined to `feed/` and cannot write `keep/` |
| `PINATA_GATEWAY` | `promote-keep-set` script | Legacy-row fetches during promotion; optional, defaults to a dedicated (faster) gateway |
| `PROMOTE_CONCURRENCY`, `PROMOTE_RATE_LIMIT` | `promote-keep-set` script | Sweep concurrency (default 8) and requests/min against the gateway + B2 (default 600) |
| `ORIGIN` | api | Space Invaders origin base URL the `image_url` resolver falls back to for legacy (no `image_tier`) rows; defaults `https://api.space-invaders.com` |
| `B2_DOWNLOAD_BASE`, `B2_BUCKET` | api | Backblaze B2 download host and bucket name the `/i/:flash_id` redirect builds its tokened URL against |
| `B2_BUCKET_ID`, `B2_API_KEY_ID`, `B2_API_KEY` | api | Bucket id and a download-only key pair the api uses to mint scoped, prefix-limited download-authorization tokens server-side (the bucket itself is `allPrivate`, never public) |
| `API_KEY`, `TRUST_PROXY_HOPS`, `RATE_LIMIT_SIGNUP_PER_10MIN`, `RATE_LIMIT_IDENTIFICATION_PER_MIN`, `CORS_ORIGINS`, `GRAPHQL_INTROSPECTION` | api | Hardening knobs (see project `CLAUDE.md`) |
| `METRICS_PORT` | All | Prometheus metrics port |
| `LOKI_URL` | All (optional) | Loki URL for log shipping (e.g., `http://loki:3100`). Unset in production. |
| `PORT` | api | GraphQL API port (default: 4000) |

`agent-invaders` has its own set (Fireworks, Farcaster signer, Tavily and more). See `.env.example`.

## Tests

```sh
npm run typecheck   # every app, lib and script
npm test            # vitest across libs, apps and scripts
```

CI runs both on every push and pull request, in `.github/workflows/ci.yml`.

## Releases

Versions follow [semantic versioning](https://semver.org/). The repo has one version for all five services. The version in the root `package.json` is the source of truth.

To cut a release:

1. On a branch, run `npm version minor --no-git-tag-version`. Use `patch` for fixes and `major` for breaking changes. Use Node 22's own npm 10, so the lockfile keeps its format.
2. Open a pull request with that change and merge it.

When the new version lands on `main` and CI passes, the workflow creates the `v1.2.3` tag and a GitHub release. The release notes list every pull request merged since the last release. If the version did not change, nothing happens.

A release is a named point in history. It does not gate deploys: every push to `main` deploys, whether or not it is a release. A version bump changes `package.json`, which every service watches, so merging one redeploys all five.

All releases are on the [releases page](https://github.com/gitpancake/flashcastr.services/releases).

## Deployment

All five services run on Railway and deploy on every push to `main`. Each one has:

- **Root directory:** `apps/<service-name>`
- **Dockerfile:** `apps/<service-name>/Dockerfile`
- **Watch paths:** `apps/<service-name>/**`, `libs/**`, `package.json`, `tsconfig.base.json`

Each Dockerfile bundles its app into one file with esbuild. The api's deploy runs pending migrations before the new container starts, and stops the deploy if one fails. So merging a migration deploys it.

The services reach Postgres over Railway's internal network. `CLAUDE.md` has the build and deploy details.

## Licence

MIT.
