# The JavaScript SDK (`@pg-pilot/js`)

Status: decided and implemented in `packages/sdk`. Written before the code.

## Goals and non-goals

One small package that talks to a project through the **gateway** (`/rest/v1`, `/realtime/v1`,
`/storage/v1`) with a project key. Browsers, Node 20+, edge runtimes (Workers, Deno, Bun, Vercel
Edge). No server-side secrets in the browser path. No sign-up flows, no CLI, no docs site yet.

## Package

- Name `@pg-pilot/js`, ESM + CJS builds, TypeScript types, `sideEffects: false`, **zero runtime
  dependencies**. It uses the `fetch` and `WebSocket` globals; both can be injected
  (`options.fetch`, `options.WebSocket`), which is how Node 20 (no global `WebSocket`) uses `ws`.
- Entry points, so a bundler only takes what is used:

  | Import | Contains |
  | --- | --- |
  | `@pg-pilot/js` | `createClient` with everything below |
  | `@pg-pilot/js/postgrest` | **core**: `createDataClient` (`from`, `rpc`, `auth`), errors, retries |
  | `@pg-pilot/js/realtime` | `RealtimeClient`, `RealtimeChannel` (works alone, no REST code) |
  | `@pg-pilot/js/storage` | `StorageClient` |
  | `@pg-pilot/js/gen-types` | `generateTypes(openapi)` and `fetchOpenApi` for the type generator |

- **Bundle budget (checked in CI by `pnpm --filter @pg-pilot/js size`, part of `build`)**: core under
  15 KB gzipped. The numbers are in the package README and the final report.

## Public API

```ts
const client = createClient<Database>(url, key, options?)
```

`url` is the project URL (`https://<ref>.pg-pilot.example.com`, or `http://localhost:4200/p/<ref>`
in development). `key` is the anon key in a browser, the service_role key only on a server.

`options`: `schema`, `headers`, `fetch`, `WebSocket`, `throwOnError`, `retry`, `realtime`,
`accessToken`, `suppressBrowserKeyWarning`.

- **`client.from(table)`** returns a query builder (a thenable: `await` runs it).
  Reads `select(columns?, { count?, head? })`; writes `insert(rows, { returning?, count?, defaultToNull? })`,
  `update(values, opts)`, `upsert(rows, { onConflict?, ignoreDuplicates?, returning?, count? })`,
  `delete(opts)`. Filters `eq neq gt gte lt lte like ilike in is not or` plus `match`, `filter`.
  Modifiers `order limit range single maybeSingle abortSignal throwOnError idempotent`.
  Writes return nothing by default (`return=minimal`); `returning: 'representation'` or a trailing
  `.select()` returns the rows.
- **`client.rpc(fn, args?, { get?, head?, count? })`** calls a Postgres function; the result is a filter builder.
- **`client.channel(name)`** / **`client.realtime`**: `channel.on('postgres_changes', { event, schema, table, filter }, callback)`,
  `channel.onReconnect(cb)`, `channel.subscribe(statusCallback)`, `client.removeChannel(channel)`.
- **`client.storage.from(bucket)`**: upload, download, list, remove, move, copy, createSignedUrl, createSignedUploadUrl, uploadToSignedUrl, getPublicUrl and getBucket. Uses project-key gateway routes with the current auth token. All asynchronous calls follow `{data,error}` and throwOnError.

### Results and errors

Every call resolves to `{ data, error, count, status, statusText }` and **does not throw**. With
`throwOnError: true` (client option or `.throwOnError()` per call) it throws the `SpernixError` instead.

`SpernixError extends Error`: `code`, `message`, `status` (0 for network errors), `hint`, `details`,
`requestId` (the gateway's `x-request-id`). `code` is PostgREST's/Postgres' own code when there is one
(`42501`, `23505`, `PGRST116`, ...); gateway and transport failures get stable codes:
`unauthorized` 401, `not_found` 404, `payload_too_large` 413, `rate_limited` 429, `bad_gateway` 502,
`unavailable` 503, `timeout` 504, `network_error` (fetch failed), `aborted` (signal), `invalid_response`,
`invalid_argument`.

### Keys

The anon key belongs in browsers. If the key's `role` claim is `service_role` **and** the code runs in
a browser (`window` and `document` exist), the SDK prints one `console.warn` per page load. It never
refuses (a trusted internal tool is legitimate); `suppressBrowserKeyWarning: true` silences it. The
key is only ever sent in `apikey` / `Authorization` headers, and, for WebSockets (browsers cannot set
headers), in the `apikey` query parameter, as the gateway expects. An access token set through
`client.auth` replaces the key in `Authorization` and in the WebSocket parameter.

### Retries

- Retried: **GET/HEAD** (and `rpc(..., { get: true })`) on network errors and on 429, 502, 503, 504.
- **Not retried:** POST, PATCH, PUT, DELETE (inserts, updates, upserts, deletes, POST `rpc`), because a retry
  after a lost response can repeat a write. Opt in per call with `.idempotent()` (for example an upsert,
  or an insert with a client generated primary key) or globally with `retry.writes: true`.
- Backoff: exponential with full jitter, `baseDelayMs` 300, `maxDelayMs` 3 000, `retries` 2 by default;
  `Retry-After` is honoured (capped at `maxDelayMs`). `retry: false` turns it off. An aborted signal stops at once.

### Realtime client

Implements the gateway protocol (`ready`, `subscribe`/`subscribed`, `unsubscribe`, `event`,
`ping`/`pong`, `heartbeat`, `reconnect`, `error`) over one WebSocket per client.

- Reconnect with exponential backoff and jitter (500 ms to 15 s), then **resubscribe everything**.
  Close codes `4401`, `4403`, `4400` are final (bad key, realtime off, protocol): no retry, status
  `CHANNEL_ERROR`. `4429` (over the plan limit) retries slowly.
- Heartbeat: a `ping` every 20 s; no answer within 10 s drops the socket and reconnects.
- Statuses to the `subscribe` callback: `SUBSCRIBED`, `CHANNEL_ERROR`, `TIMED_OUT`, `CLOSED`.
- **Delivery is at most once with no replay** (see `data-api-realtime.md` 5.1). After every reconnect, and when
  the gateway says `reconnect`, the SDK calls the channel's `onReconnect` hooks: that is where the app
  **refetches** what it shows. The SDK never pretends events were not missed.
- Filters: the gateway supports one `column = value` filter per subscription, written
  `filter: 'owner=eq.alice'`. Other operators are rejected by the SDK before they are sent.
- Changing the access token reconnects the socket with the new token and resubscribes.

### Storage protocol

Implemented [storage gateway decision](storage-gateway.md). Private defaults deny all operations; service_role bypasses. Owner metadata records the authenticated JWT sub on first upload. The dashboard tester and gateway use the shared evaluator. Downloads stream with Range; public URL reads stay credential-free. Gateway-issued scoped signed URLs have a separate token purpose and cannot act as user JWTs.

The storage client reuses the REST transport's key, current auth token, retry/error mapping, and version header. Binary bodies bypass JSON encoding. Blob/ArrayBuffer inputs support native browser XHR progress, abort, and multipart; ReadableStream inputs require an exact size and stream with backpressure. Multipart default threshold is 64 MiB, parts 16 MiB, concurrency 3 (1?10). A saved onResume snapshot plus the same original file resumes by reconciling the server's completed-part manifest. No file hash is stored: selecting the same source is the caller's responsibility. Automatic safe part retries apply to fetch; XHR transport errors retain the session for explicit resume. Explicit abort removes the session; uncertain network errors retain it for 24 hours. Streams cannot resume without a seekable source. Signed upload helper rejects origins/project/bucket/path outside its StorageBucket before sending bytes and never attaches project credentials to a signed URL.

Quickstart: see the SDK README and executable `packages/sdk/test/stack/storage-quickstart.ts`. No runtime dependencies were added. Size gates now enforce storage <8 KiB and root <15 KiB gzip as well as REST <15 KiB.

### Versioning and compatibility

Semver. Every request carries `x-spernix-client: spernix-js/<version>` (the gateway allows it in CORS and
drops it before PostgREST). Compatibility: SDK 0.x targets gateway `/rest/v1` backed by PostgREST 14 and
realtime protocol v1 (the messages above). A new gateway never removes a field the SDK reads without a
major SDK release; unknown messages from the server are ignored by the SDK.

### PostgREST mapping details

- `range(from, to)` and `limit(n)` use the `offset`/`limit` query parameters, which PostgREST treats like
  the `Range` header but do not add a header that needs a CORS preflight. A `count` option sends
  `Prefer: count=exact|planned|estimated`; the total comes from `Content-Range` (`0-9/42`, `*/0`, `0-9/*`).
  206 is a normal partial response; 416 is returned as a server error.
- Query strings are built by hand with `encodeURIComponent` on keys and values. Values inside `in.(...)`
  and `or=(...)` lists are double-quoted when they contain a comma, parenthesis, quote, backslash,
  colon, dot-only ambiguity or whitespace, with `"` and `\` escaped.
- `select` strips whitespace outside quoted names: `'*, other(*)'` is sent as `*,other(*)`.
- `single()` sends `Accept: application/vnd.pgrst.object+json` (406 `PGRST116` when not exactly one row);
  `maybeSingle()` reads a normal array and returns `null` for zero rows (an error for more than one).
- An unfiltered `update()`/`delete()` is sent as written, like PostgREST does; the dashboard's SQL guard
  does not apply here.

### Types generation

`scripts/gen-types.mjs` (and `generateTypes` from `@pg-pilot/js/gen-types`) reads the project's
OpenAPI document that PostgREST publishes at `GET /rest/v1/` with the **service_role** key, and writes a
`Database` type. Limits worth knowing: OpenAPI does not say whether a column with a default is nullable,
so such columns are typed `T | null`; functions' return types are `unknown`. It does not need a
dashboard session.
