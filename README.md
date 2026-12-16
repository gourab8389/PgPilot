# PG Pilot

PG Pilot is a managed PostgreSQL platform with database provisioning, connection pooling, a SQL
editor, backups, a Data API, realtime subscriptions, object storage, and a JavaScript SDK.

PG Pilot development and maintenance by **Gourab Dey**. The source originated as Spernix at
**Spera Digital Consulting Services**.

The product name and workspace packages use PG Pilot and `@pg-pilot/*`. Existing deployments
continue to use their configured domains and resource identifiers.

## Folder structure

```
.
├── apps/
│   ├── web/        @pg-pilot/web    Next.js (App Router), Tailwind CSS, shadcn/ui
│   ├── api/        @pg-pilot/api    NestJS public API
│   ├── agent/      @pg-pilot/agent  NestJS agent: runs Postgres containers through Docker
│   └── gateway/    @pg-pilot/gateway Data API, realtime, and storage gateway
├── packages/
│   ├── config/     @pg-pilot/config Shared tsconfig bases and ESLint configs
│   ├── types/      @pg-pilot/types  Shared DTOs and enums
│   ├── ui/         @pg-pilot/ui     Shared UI workspace
│   ├── storage/    @pg-pilot/storage Shared object storage and encryption
│   ├── orm-smoke/  @pg-pilot/orm-smoke ORM connection examples and checks
│   └── sdk/        @pg-pilot/js     JavaScript client SDK
├── infra/
│   └── docker-compose.dev.yml      Local Postgres, Redis, MinIO, Mailpit
└── docs-content/                   Product documentation
```

Tooling: pnpm workspaces, Turborepo, TypeScript (strict), ESLint (shared config in
`@pg-pilot/config`), Prettier (root `.prettierrc.json`).

## Prerequisites

- Node.js 24 LTS (`nvm use` reads `.nvmrc`)
- pnpm 11 (`corepack enable` picks up the version pinned in `package.json`)
- Docker with Docker Compose v2

## Quick start

```bash
pnpm install

# Environment files (adjust as needed)
cp .env.example .env
cp apps/api/.env.example apps/api/.env
cp apps/agent/.env.example apps/agent/.env
cp apps/gateway/.env.example apps/gateway/.env
cp apps/web/.env.example apps/web/.env.local

# Start local infrastructure (waits until all containers are healthy)
pnpm infra:up

# Run every app in watch mode
pnpm dev
```

Check that it works:

```bash
curl http://localhost:4000/health   # {"status":"ok","service":"spernix-api"}
curl http://localhost:4100/health   # {"status":"ok"}
open http://localhost:3000
```

Stop the infrastructure with `pnpm infra:down`. Data stays in named Docker volumes.

### Root scripts

| Script             | Description                                  |
| ------------------ | -------------------------------------------- |
| `pnpm dev`         | Run all apps and packages in watch mode      |
| `pnpm build`       | Build every workspace                        |
| `pnpm lint`        | Lint every workspace with the shared rules   |
| `pnpm typecheck`   | Type-check every workspace                   |
| `pnpm test`        | Run unit tests in every workspace            |
| `pnpm format`      | Format the repository with Prettier          |
| `pnpm db:migrate`  | Apply/create Prisma migrations (apps/api)    |
| `pnpm db:seed`     | Seed the dev database (development only)     |
| `pnpm infra:up`    | Start the dev containers and wait for health |
| `pnpm infra:down`  | Stop and remove the dev containers           |
| `pnpm clean:cache` | Remove `.turbo/cache` and `.next/cache`      |

The Turborepo cache (`.turbo/cache`) can grow to several GB over time. Run `pnpm clean:cache`
when disk space is tight; the next build simply repopulates it.

## Configuration notes

- Set `GATEWAY_BASE_DOMAIN` to the deployed project domain in both the API and gateway. The example domain is reserved for documentation.

- `ALLOW_REAL_SMTP=1` (apps/api) is a development-only override and is refused when `NODE_ENV` is
  not `development`; the API logs a warning at startup while it is on.
- `TRUST_PROXY` (apps/api): number of reverse-proxy hops in front of the API. Keep `0` in
  development. Set `1` when the API runs behind a single proxy such as Caddy, so rate
  limiting and audit logs use the real client IP from `X-Forwarded-For` (never set it higher
  than the number of proxies you actually run, or clients can spoof their IP).

## Running the agent

The agent (apps/agent) is the only component that talks to Docker. It creates Postgres
containers through the Docker Engine API (dockerode), never through a shell, and keeps no
state of its own: Docker labels (`spernix.managed`, `spernix.instance`) and comments on
roles and databases record what exists. The API calls it with HMAC-signed requests, so
`AGENT_SHARED_SECRET` must be identical in `apps/api/.env` and `apps/agent/.env`.

- **Windows (Docker Desktop):** start Docker Desktop first. Leave `DOCKER_SOCKET` empty;
  the agent uses the named pipe `//./pipe/docker_engine`. Containers publish their ports on
  127.0.0.1 and Docker Desktop forwards them to the Windows host, so the agent reaches them
  directly.
- **Linux:** the agent needs access to `/var/run/docker.sock` (run it as a user in the
  `docker` group, or set `DOCKER_SOCKET` for rootless Docker, e.g.
  `/run/user/1000/docker.sock`). Access to the Docker socket is equivalent to root, so run
  the agent only on database hosts and keep `BIND_HOST=127.0.0.1` unless the API runs on
  another machine.

On first start the agent pulls the pinned Postgres images (`postgres:16.15-bookworm`,
`postgres:17.11-bookworm`) in the background. `SHARED_PG_SUPERUSER_PASSWORD` is the
superuser of the shared clusters and the root of every dedicated container's admin password;
do not change it once instances exist.

### Connection pooling

Clients reach projects through two PgBouncer containers per node: `spernix-pgbouncer-tx`
(transaction mode, port 6543) and `spernix-pgbouncer-session` (session mode, port 5432 in
production, 15432 in development). TLS is required; `pnpm certs:dev` creates a self-signed
dev certificate in infra/certs. Userlists hold SCRAM verifiers only (mode 0600) and the
PgBouncer admin console is disabled. Backends are reached over the data network by
container name.

Postgres containers keep a 127.0.0.1-only port mapping used solely by the agent for health
checks and administration. This avoids exec and short-lived probe containers; the tradeoff
is that local processes on the database host can reach the port, but they still need
credentials and nothing outside the host can.

### Object storage

Per-project buckets run on [Garage](docs/decisions/storage-engine.md) (`dxflrs/garage:v2.1.0`).
The agent starts and owns the container `spernix-storage-garage` (own named volume
`spernix-storage-garage-data`, Docker data network, ports bound to 127.0.0.1 only: S3 `3900`,
admin `3903`) and is the only component that holds its admin token (`STORAGE_ADMIN_TOKEN`,
`STORAGE_RPC_SECRET` in apps/agent/.env). The API and the browser never see engine credentials:
uploads and downloads use 5 minute presigned URLs, and users get S3 access keys limited to their
own project's buckets. Project backups do **not** include storage objects. If another local
service already uses 3900/3903, change `STORAGE_S3_PORT` / `STORAGE_ADMIN_PORT`.

Deleting a project removes its buckets, objects and keys. The reconciler also flags any ACTIVE
project whose database instance is missing on the node, or whose stored password no longer
authenticates (see docs/decisions/owner-role-guard.md); it never deletes anything itself.

### Data API, Realtime and the gateway

`apps/gateway` (port 4200) is the single public entry point per project: `/rest/v1` (PostgREST,
started on demand by the agent), `/realtime/v1/websocket` and `/storage/v1/object/public`. Locally use
`http://localhost:4200/p/<ref>/...`; in production the host uses the project reference and `GATEWAY_BASE_DOMAIN`. Both
features are opt-in per project (API tab). Copy `apps/gateway/.env.example` to `.env`; the secrets must
match the API's. Design and limits: docs/decisions/data-api-realtime.md.

### Cleaning up development data

**Never remove agent-managed containers or volumes by hand** (`spernix-pg-*`, `spernix-shared-pg*`,
`spernix-storage-garage*`). They hold the databases of your projects; deleting them leaves the metadata
saying "Active" while the database is gone. Use the purge script instead, with the agent running:

```bash
pnpm build
pnpm dev:purge-projects --yes   # deletes through the normal flow; removes rows of MISSING instances
```

It refuses to run when `NODE_ENV=production`. Test suites delete the projects they create.

## Ports

| Service            | Port        | URL / notes                              |
| ------------------ | ----------- | ---------------------------------------- |
| Web (Next.js)      | 3000        | http://localhost:3000                    |
| API (NestJS)       | 4000        | http://localhost:4000/health             |
| Agent (NestJS)     | 4100        | http://localhost:4100/health             |
| Postgres instances | 55000-55999 | 127.0.0.1 only (agent `PORT_RANGE_*`)    |
| Postgres 16 (meta) | 5434        | `spernix` / `spernix`, db `spernix_meta` |
| Redis 7            | 6389        |                                          |
| MinIO S3 API       | 9000        |                                          |
| MinIO console      | 9001        | http://localhost:9001                    |
| Mailpit SMTP       | 1025        |                                          |
| Mailpit UI         | 8025        | http://localhost:8025                    |

Postgres and Redis use non-standard host ports (5434 and 6389) so they do not clash with
other local stacks. To change them, set `POSTGRES_PORT` / `REDIS_PORT` in the root `.env`
and update `DATABASE_URL` / `REDIS_URL` to match.
