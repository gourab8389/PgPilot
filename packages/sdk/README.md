# @pg-pilot/js

Typed Data API, realtime and policy-controlled storage for PG Pilot. Zero runtime dependencies;
ESM, CommonJS, browsers, Node 20+ and edge runtimes. Core: under 15 KiB gzipped.

## Quickstart

Enable the Data API in your project's dashboard. Create a `posts` table with an `id`
primary key and a `title text` column. Enable RLS, grant the anon role SELECT,
INSERT and DELETE, and add policies permitting your intended reads and writes.
Use the project URL and **anon** key from the API tab; keep service_role keys on servers.

```js
import { createClient } from '@pg-pilot/js';
const client = createClient(projectUrl, anonKey);
const { data, error, count } = await client.from('posts')
  .select('id, title', { count: 'exact' }).order('id').range(0, 9);
if (error) throw error;
console.log(data, count);
const inserted = await client.from('posts')
  .insert({ title: 'Hello PG Pilot' }).select('id, title').single();
if (inserted.error) throw inserted.error;
await client.from('posts').delete().eq('id', inserted.data.id);
```

In this repository: `pnpm --filter @pg-pilot/js build`, set `SPERNIX_URL` and
`SPERNIX_ANON_KEY` in your environment, then run
`node packages/sdk/examples/basic/main.mjs`. The dev-only example uses the built
package and removes the row it inserts. It is excluded from package publication.
The real-stack quickstart runner provisions the RLS table and public bucket for you.

Executed on the local stack during the 2026-11-13 handoff:

```text
Read 0 posts (total 0)
Inserted: SDK quickstart 1794565339087
Deleted the example post
http://127.0.0.1:4200/p/<ref>/storage/v1/object/public/public-assets/docs/hello%20world.txt
SDK test project deprovisioned; live projects created by this run: 0
```

```js
const channel = client.channel('posts')
  .on('postgres_changes', { event: '*', table: 'posts' }, console.log)
  .onReconnect(() => { /* refetch the displayed data */ })
  .subscribe(console.log);
// Later:
client.removeChannel(channel);
```

Enable realtime and publish the table first. Events are **at most once, without replay**;
refetch after reconnects. A visibility read observes current row state, so fast updates
can coalesce and deleted rows can disappear before they are read. Node 20 requires
an injected WebSocket: `createClient(url, key, { WebSocket })`, e.g. from `ws`.
REST works without WebSocket. `options.fetch` injects a custom fetch implementation.

Queries support `select`, `insert`, `update`, `upsert`, `delete`, `rpc`; filters
`eq/neq/gt/gte/lt/lte/like/ilike/in/is/not/or/match/filter`; `order`, `limit`, `range`,
`single`, `maybeSingle`, `abortSignal`, `throwOnError`, `idempotent`.
Writes return no rows unless you chain `.select()` or request
`returning: 'representation'`. Results carry `data`, `error`, `count`, `status`.
Errors include code, message, status, hint and requestId. Use `throwOnError: true`
to throw. GET/HEAD retry transient failures with jitter; writes (including upserts)
require `.idempotent()` or `retry.writes: true`. `retry: false` disables retries.

For your own authenticated JWTs use `client.auth.setSession(jwt)` or
`setAccessToken(jwt)`; `getSession()` and `clearSession()` manage the in-memory token.
There are no sign-up or refresh flows.

## Storage boundary

Storage uses project-key authenticated gateway routes. Private buckets start with all four policies set to `NONE`; configure them in bucket settings. `service_role` bypasses policies and must stay on your server. Public buckets grant reads only.

```ts
import { createClient } from '@pg-pilot/js';
const client = createClient(process.env.SPERNIX_PROJECT_URL!, process.env.SPERNIX_ANON_KEY!);
client.auth.setSession(process.env.SPERNIX_USER_JWT!); // role authenticated, nonempty sub
const files = client.storage.from('private-assets');
const { data, error } = await files.upload('hello.txt', new Blob(['Hello, storage!'], { type: 'text/plain' }));
if (error) throw error;
console.log(data.path);
const download = await files.download('hello.txt');
if (download.error) throw download.error;
console.log(await download.data.text());
console.log((await files.list()).data);
const signed = await files.createSignedUrl('hello.txt', 60);
if (signed.error) throw signed.error;
console.log(await (await fetch(signed.data.signedUrl)).text());
await files.remove(['hello.txt']);
```

The equivalent quickstart is executed by `test/stack/storage-quickstart.ts` during this run.
For browsers, pass `onProgress: percent => ?` and `signal` to `upload`.
Blob and ArrayBuffer uploads of at least 64 MiB use multipart (16 MiB parts, concurrency 3, configurable 1?10). Save `onResume(state)` in your application, then pass `resume: state` with the **same file** after a network failure. The server reconciles completed parts; sessions expire after 24 hours. A resume state identifies an upload but still requires the original identity's current JWT. Caller abort cancels outstanding parts and deletes the multipart session. Custom fetch implementations can report completed-part progress; native browser uploads use XHR byte progress.

Streams require `size` and stream once with backpressure; resumable multipart requires a Blob/ArrayBuffer for random access. A stream can be up to 5 GiB subject to plan/bucket limits. Browser fetch request streams require browser transport support (typically HTTPS/HTTP2); use Blob for broad browser compatibility.

Additional methods: `copy(from,to)`, `move(from,to)`, `remove(paths)` (up to 100), `list(prefix,{limit,cursor,search})`, `getBucket()`, `getPublicUrl(path)`, `createSignedUploadUrl(path,{size,contentType,expiresIn,upsert})`, and `uploadToSignedUrl(path,signedUrl,body,{contentType,signal,onProgress})`. Signed uploads go through the gateway, keep their exact size/MIME/path/method binding, expire within an hour, and recheck policy/quota at consumption. Download links default to 60 seconds (maximum 7 days). Rotation revokes both kinds. Bucket create/delete remain dashboard operations.


## Types and package entry points

Use `createClient<Database>(url, key)` with types generated by:

```powershell
$env:SPERNIX_URL = 'http://localhost:4200/p/<ref>'
# Set SPERNIX_SERVICE_KEY privately in the environment.
node packages/sdk/scripts/gen-types.mjs --out database.types.ts
```

The helper reads PostgREST OpenAPI through the gateway. Defaults/nullability are
conservative and function return types are `unknown`; inspect the generated types.
Entry points: `/postgrest` (REST only), `/realtime`, `/storage`, `/gen-types`, or
the root for all features. Semver 0.1.0 targets PostgREST 14 and realtime v1;
requests identify the client using `x-spernix-client`.

## Verification

`pnpm --filter @pg-pilot/js build` enforces the 15 KiB core gzip budget.
`test`, `typecheck`, `lint`, and `node scripts/smoke.mjs` run from this package.
For real-stack Node and Chromium suites, start infra, migrate, build, and run
the API with Mailpit, agent and gateway; then set `RUN_STACK_TESTS=1` and run
`test:stack` and `test:browser`. Set `NODE_BIN` to a Node 20 executable to repeat
the Node suite there. Every run deletes its disposable project through deprovisioning.

The disposable-project quickstart and benchmark use the same runner:
`RUN_STACK_TESTS=1 node scripts/run-stack.mjs test/stack/quickstart.ts` and
`RUN_STACK_TESTS=1 node scripts/run-stack.mjs test/stack/benchmark.ts` (from this
package; in PowerShell set `$env:RUN_STACK_TESTS='1'` first). The benchmark also
requires built gateway output and its local environment file. It prints timings,
never project credentials.

Measured bundles (KiB, minified gzip at level 9):

| Entry | Raw | Minified | Gzip |
| --- | ---: | ---: | ---: |
| Core /postgrest | 20.20 | 11.03 | 4.46 |
| /realtime | 11.76 | 6.62 | 2.54 |
| /storage | 18.04 | 9.91 | 3.98 |
| Root | 43.07 | 23.81 | 8.59 |
