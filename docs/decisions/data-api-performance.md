# Data API throughput: where the time went

Test: 100 concurrent clients, 10 s, `GET /rest/v1/notes?select=id,body&limit=10` with the anon key through
the gateway (1 000-row table, STARTER project on the shared Postgres 17 cluster, everything on one
8-core Windows machine that also ran the load generator, a browser and other projects).

## Before

| | req/s | p50 | p95 | p99 |
|---|---|---|---|---|
| via gateway | 59 | 1 217 ms | 4 495 ms | 7 494 ms |
| PostgREST directly (loopback, minted token) | 71 | 1 196 ms | 4 400 ms | 6 997 ms |

The gateway was not the problem: going around it gave the same numbers. `docker stats` showed the
PostgREST container pinned at its limit (0.5 CPU) while Postgres sat at 9 % CPU.

## Causes and fixes

1. **CPU limit 0.5.** Raising it to 2 CPUs alone took the direct test from 71 to 255 req/s. The limit is
   now config per tier: `DATAAPI_CPUS_STARTER` (default 1) and `DATAAPI_CPUS_DEDICATED` (default 2).
2. **Pool size 5.** Now `DATAAPI_POOL_STARTER` (8) and `DATAAPI_POOL_DEDICATED` (20). The connector
   role's connection limit follows (pool + 2) and is re-applied on every ensure.
3. **Haskell runtime threads.** PostgREST starts one runtime thread per *host* core, and inside a CPU
   quota those threads fight over the quota. The container now gets `GHCRTS=-N<cpus>`. This was the
   largest single effect at 1 CPU: roughly 100 req/s became 500+.
4. **Gateway per-request work.** Key verification is memoised on the (short lived) project object, so a
   rotated key stops working as soon as the directory entry is replaced; the internal JWT is reused for
   20 s of its 60 s life; the two rate-limit counters are one Redis pipeline (one round trip instead of
   up to four); the upstream call uses `node:http` with a keep-alive agent and pipes the response
   without the web-stream conversion.

## After

Runs are noisy on a shared desktop (the same build gave 556, 418 and 225 req/s in three consecutive runs
while other processes used the CPU). See the final report for the numbers of the last run. Direct to
PostgREST the same container reaches about 690 req/s with p95 about 270 ms, so the gateway costs about a
third of the achievable throughput on this machine, most of it the Node process sharing cores with the
load generator.

## Notes

### Tuning by tier

Tracked defaults are Starter **1 CPU / 8 PostgREST connections**, Dedicated
**2 CPUs / 20 connections**. Configure the agent with `DATAAPI_CPUS_STARTER`,
`DATAAPI_CPUS_DEDICATED`, `DATAAPI_POOL_STARTER`, and `DATAAPI_POOL_DEDICATED`.
PostgREST runtime threads follow its CPU allowance. Increase CPU first when its
container is CPU-bound; increase the pool only when connections are saturated
and PostgreSQL has capacity (reserve connections for maintenance/realtime).
The connector role limit follows pool + 2. Re-ensure enabled Data APIs after tuning.

The **833.1 req/s** result below used a **2-CPU Starter override** and benchmark
rate limits of **1,000,000/min per project and per key**. It is not the tracked
Starter default or a promised sustained plan throughput. At the tracked 1-CPU
Starter setting the recorded instrumented run was **475.4 req/s**, p50 185.13 ms,
p95 363.76 ms, p99 582.84 ms; direct PostgREST was 578.8 req/s.
Gateway `RATE_LIMIT_PER_PROJECT` and `RATE_LIMIT_PER_KEY` default to 6,000 and
3,000/min respectively and apply to both tiers today. There are no hidden
per-tier request-rate defaults. Lift them explicitly only in controlled load
tests; production changes must account for the busiest key and shared node capacity.

### 2026-11-13 continuation verification

The final quiet run used 100 clients for 10 seconds, a 1,000-row RLS table and
`select=id,title&limit=10`. With the local `DATAAPI_CPUS_STARTER=2` override,
the normal gateway returned **833.1 req/s**, p50 **110.15 ms**, p95 **172.73 ms**,
p99 **277.96 ms**, and no HTTP errors. Direct PostgREST returned 1,024.1 req/s
(81.87 / 188.68 / 390.03 ms). The requested target was met.

Gateway probes measured directory p95 0.05 ms, key verification 0.01 ms,
Redis rate-limit roundtrip 27.25 ms, runtime/upstream response headers 71.51 ms.
A single owner-role EXPLAIN measured 0.035 ms execution; it is not a measurement
of concurrent PostgREST database work. Earlier runs during browser/build activity
gave 420–475 req/s and p95 364–378 ms. These desktop results are sensitive to
competing CPU work. The original baseline above is historical evidence, not a
reconstruction of the old code during this continuation.

Reproduce from `packages/sdk` after building the gateway and starting the stack:
set `RUN_STACK_TESTS=1`, then
`node scripts/run-stack.mjs test/stack/benchmark.ts`. It provisions and deprovisions
its own project, prints aggregate timings, and never prints keys/internal tokens.

- Rate limits (6 000/min per project, 3 000/min per key) cap sustained traffic by design. They are now
  `RATE_LIMIT_PER_PROJECT` and `RATE_LIMIT_PER_KEY` so a benchmark can lift them.
- `MAX_BODY_BYTES`, `MAX_RESPONSE_BYTES` and `REQUEST_TIMEOUT_MS` are overridable for the same reason
  (the integration tests use small values).
