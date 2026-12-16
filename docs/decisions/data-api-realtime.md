# Data API and Realtime

Status: accepted (2026-11-05). PostgREST image `postgrest/postgrest:v14.1` (pinned, never `:latest`).

Both features are **opt-in per project** and off by default, so an idle project costs nothing.
Browsers and SDKs only ever talk to the **Gateway** (`apps/gateway`); PostgREST, the realtime
consumer and the databases are never reachable from outside.

## 1. Data API engine: PostgREST, one hardened container per enabled project

- **Choice:** one PostgREST container per *enabled* project, stopped after N idle minutes
  (`DATAAPI_IDLE_MINUTES`, default 15) and started by the gateway on the first request.
- **Why not one per node:** PostgREST has one database connection pool, one JWT secret and one
  schema cache per process. A shared process would need one secret for all projects (a leak or
  bug crosses projects) and would reload every project's cache on any DDL. One container per
  project gives isolation by construction, a per-project memory limit, and per-project idle stop.
- **Cost:** about 15-25 MB resident per running instance (measured in the proof), 0 when idle-stopped.
  Cold start is about 1-2 s (the gateway holds the request and answers 503 with `Retry-After`
  after 10 s). The tradeoff is more containers on a big node; the idle stop bounds that to the
  number of *active* Data API projects.
- Runs read-only, all capabilities dropped, `no-new-privileges`, pid and memory limits, data
  network only, rotated json-file logs. **Deviation:** the container publishes a port on
  `127.0.0.1` only (like the Postgres containers) so a gateway running on the host (Windows
  dev) can reach it; in production the gateway runs on the data network and needs no host port.

## 2. Database roles (namespaced per project)

Roles are cluster-global on the shared cluster, so every role carries the project's role base
(`spx_u_<hex>`):

| Role | Attributes | Used for |
| --- | --- | --- |
| `<base>_anon` | NOLOGIN | requests with the anon key |
| `<base>_auth` | NOLOGIN | requests with a project-signed JWT (`role: authenticated`) |
| `<base>_svc` | NOLOGIN, **BYPASSRLS** | requests with the service_role key |
| `<base>_pgrst` | LOGIN, NOINHERIT, `CONNECTION LIMIT` | PostgREST's own connection |

`<base>_pgrst` may only `SET ROLE` to the three (granted `WITH INHERIT FALSE, SET TRUE`) and has
`CONNECT` on this project's database only. The three roles have `CONNECT` on this database only
(PUBLIC connect is already revoked on the cluster), so a role of project A cannot connect to B.
BYPASSRLS on `_svc` only applies to tables it has privileges on, which are this project's.

**Mapping:** the gateway verifies the incoming key or JWT (`verifyProjectKey`), then mints a short
lived (60 s) **internal JWT** `{ role: "<base>_anon" | "<base>_auth" | "<base>_svc" }` signed with
a per-project internal secret that only the gateway and that project's PostgREST know. Clients
never see namespaced names and cannot send their own internal JWT (incoming auth headers are
stripped).

## 3. Row security defaults

- New tables get **no grants** for `anon` and `authenticated`. Nothing becomes public by accident.
- `service_role` gets everything on the exposed schemas (it is the server key).
- The UI lists every table with an RLS badge and grant toggles per operation, warns when a table has
  grants but RLS is off ("anyone with your anon key can read this table"), and offers *Enable RLS*
  (a confirmed SQL statement run through the query runtime).
- With RLS on and no policy, access is denied (Postgres default).

## 4. End-user auth (out of scope)

A project's own backend can issue JWTs with `role: "authenticated"` and any `sub`, signed with the
project JWT secret (HS256, `exp` required). The gateway accepts them and maps them to the
`authenticated` role; `sub` and the claims are passed to PostgREST in the internal JWT so policies can
use `request.jwt.claims`. A full auth service is a later feature.

## 5. Realtime engine: triggers + NOTIFY, row visibility checked per subscriber role

Evaluated on evidence for a **shared cluster with many databases**:

| | Supabase Realtime (Elixir) | Logical replication consumer (pgoutput) | Triggers + `LISTEN/NOTIFY` |
| --- | --- | --- | --- |
| Needs on the cluster | tenant setup, replication, an Elixir runtime | `wal_level=logical` (restart of the shared cluster), a REPLICATION role, a slot **per database** | nothing special |
| Failure mode | heavy memory per node | consumer down => **WAL grows until the disk fills** unless guarded | consumer down => notifications are dropped, **no WAL or disk growth** |
| RLS | evaluated by its own policy checks | WAL rows are not RLS-filtered: needs a visibility check anyway | row re-read under the subscriber's role, so RLS applies |
| Memory per project | high | small, but one slot + WAL safeguards | one `LISTEN` connection |

**Decision: (c), triggers + NOTIFY.** The recommended direction (b) is the better engine for a
dedicated cluster, but on the shared cluster it forces `wal_level=logical` for everyone, makes
every project a WAL-retention risk, and still needs a visibility check per subscriber. (c) has none
of those risks and the same RLS guarantee.

- **Publishing is per table:** enabling a table creates a `spx_rt_notify` trigger (AFTER INSERT/UPDATE/DELETE,
  row level) that sends `{op, schema, table, pk}` on channel `spx_rt` (about 100 bytes, far below the
  8000 byte limit; **row data is never in the notification**).
- **The agent** holds one `LISTEN` connection per realtime-enabled instance and streams the
  notifications to the gateway over an HMAC-signed stream.
- **Visibility:** for INSERT and UPDATE the gateway asks the agent to read the row **as the
  subscriber's namespaced role** (`SET LOCAL ROLE`, RLS applies). A row the role cannot `SELECT`
  is never delivered. DELETE carries only the primary key (the row is gone, so RLS cannot be
  evaluated) and is delivered only to roles that have `SELECT` privilege on the table.
- **Guarantees:** at most once, in commit order per connection, no replay. After a reconnect the
  client must refetch (the protocol sends `reconnect` hints). TRUNCATE is not published.
- **Limits:** payload (new row) at most 256 KB, `old` is the primary key only (no REPLICA IDENTITY
  needed). Plan limits: STARTER 5 tables and 20 connections, DEDICATED 50 tables and 200.
- **Failure behavior:** if the agent's `LISTEN` connection drops it reconnects with backoff; events
  during the gap are lost, which is why clients refetch on `reconnect`. There are no slots, so the
  "abandoned slot" and "WAL limit" risks do not exist; the proof shows that writing 100000 rows with no
  consumer leaves WAL and disk unchanged.

### 5.1 Delivery semantics (what a client may rely on)

- **At most once.** An event is sent to a connected client once or not at all. Nothing is stored, so
  nothing is redelivered.
- **No replay.** There is no cursor to resume from. `commit_seq` is a counter of the current stream
  of the instance: it restarts when the agent restarts, so it is for ordering and gap detection
  inside one connection, not a durable position.
- **Ordering.** Events of one project reach one connection in the order Postgres delivered the
  notifications, which is commit order (NOTIFY is delivered at commit, in commit order). The gateway
  asks the agent about row visibility in parallel but delivers strictly in arrival order. Different
  tables share one order. There is no order across projects or across reconnects.
- **The row is read when the event is delivered**, not when it was committed. Two quick updates of a row
  can both arrive carrying the newer state. A row deleted before its visibility read can disappear
  entirely from INSERT/UPDATE delivery; notifications are not a durable change log. DELETE
  carries the primary key only; `old` is the primary key only for UPDATE and DELETE.
- **When events are lost:** the client is offline; the agent's LISTEN connection drops (about 2 s of
  backoff); the agent or gateway restarts; the connection is over the plan limit. The gateway sends
  `{"type":"reconnect"}` to every connected client when its stream was interrupted.
- **What a client must do:** treat `reconnect` and every WebSocket reconnect as "I may have missed
  changes": **refetch** the data it shows (a REST `select` with the same filters), then continue with
  events. The SDK exposes this as an `onReconnect` hook.
- **Limits:** 20 subscriptions per connection; STARTER 20 and DEDICATED 200 connections per project;
  client messages at most 8 KB; the new row at most 256 KB (larger rows are sent with the primary key
  only and `truncated: true`, so the client refetches that row); one filter per subscription
  (`column = value`); TRUNCATE is not published; only tables with a primary key can be published.
- **Latency** (this machine, one subscriber, 100 and 200 inserts): p50 about 24 ms, p95 about 60 ms,
  a back-to-back burst of 200 about 20 / 54 ms. Before the visibility read was reduced from 6 to 2
  round trips and given a small connection pool (and the Docker lookup per event removed), the same
  tests gave p50 85 ms / p95 120 ms paced and p50 2.3 s / p95 2.7 s for the burst.

## 6. Gateway

Continuation measurement (2026-11-13, 100 sequential inserts, one subscriber):
request start to delivered event p50 **31.19 ms**, p95 **44.85 ms**.
The measured stage p50/p95 values were: REST write + commit + LISTEN/agent stream
22.73/30.40 ms; visibility re-read roundtrip 11.84/16.51 ms; gateway ordering +
WebSocket hop 0.26/0.66 ms. Stage percentiles are separate distributions and must
not be added. The first stage includes the write request; it does not isolate
LISTEN alone. The SDK reconnect hook runs after subscriptions are acknowledged.

`apps/gateway` (Fastify, port 4200): project resolution (host `<ref>.<base domain>` in production,
`/p/<ref>` or `x-spernix-ref` in dev, unknown ref is a bare 404), key verification with a short
in-memory cache invalidated on key rotation (Redis pub/sub plus a version check), `/rest/v1` proxy
(on-demand start, internal JWT, header allowlist, body 2 MB, response cap, timeout, Redis rate limits
per project and per key, CORS per project, metrics without payloads), `/realtime/v1` WebSocket,
`/storage/v1/object/public` through the agent, `/health` and `/ready`, pino with redaction (no
authorization headers, keys, bodies or rows in logs).
