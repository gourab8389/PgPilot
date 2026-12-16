# Project-key storage gateway

Status: implementation decision, 2026-11-13. Written before storage route/schema code.

## Boundary and routes

Only the agent calls Garage/S3 or Docker. The gateway uses signed agent calls;
no engine URL, access key or secret is returned by these routes. Dashboard bucket
creation/deletion remains session/RBAC-only: they allocate and destroy shared
project resources, which an application key must not administer.

All paths below are relative to the project gateway URL:

| Method | /storage/v1 path | Purpose |
| --- | --- | --- |
| POST | /object/:bucket/* | Single atomic upload; declared length/type required |
| GET/HEAD | /object/:bucket/* | Authorized streaming download, Range and conditional ETag |
| GET | /object/public/:bucket/* | Existing public URL compatibility, anonymous read only |
| POST | /list/:bucket | Prefix, cursor, search and bounded page size |
| DELETE | /object/:bucket | Remove up to 100 paths |
| POST | /object/move, /object/copy | Same-bucket move/copy |
| GET | /bucket/:bucket | Non-secret bucket metadata |
| POST | /sign/:bucket | Scoped download/upload capability creation |
| GET/PUT | /signed/:bucket/*?token=... | Consume a download/upload capability |
| POST | /multipart/:bucket/start | Reserve quota and begin an invisible multipart upload |
| PUT | /multipart/:bucket/:session/:part | Upload an exact-size part |
| GET | /multipart/:bucket/:session | Resume: return received parts, never engine credentials |
| POST | /multipart/:bucket/:session/complete | Validate manifest/size, atomically publish |
| DELETE | /multipart/:bucket/:session | Abort and release reservation |

Normal routes require an anon/service_role project key or project-signed
authenticated JWT. Cookies never authorize them. Public GET is the deliberate
existing compatibility exception. Signed links are narrowly scoped capabilities
issued only after a project credential passes policy checks.

## Policies and ownership

Four policy rows per bucket: READ, WRITE, DELETE, LIST. Rules are NONE,
OWNER_ONLY, AUTHENTICATED, ANON. Defaults are all NONE (including migrated
buckets); service_role bypasses rules. Public buckets additionally allow READ to
everyone, not LIST, WRITE or DELETE. AUTHENTICATED needs role=authenticated and a
nonempty sub. ANON permits any valid project-key role, not an unauthenticated
private route. OWNER_ONLY needs authenticated sub equal to stored object owner;
creation permits that sub to create its own object. An ownerless object fails
OWNER_ONLY. SDK uploads store `spx-owner` S3 metadata. Existing dashboard/S3
objects without it remain ownerless. A direct S3 write is a separately trusted
administrative channel and is outside these gateway policy guarantees.

Overwrites preserve ownership; paths are locked during writes. Copy needs READ
on source and WRITE on destination; move additionally needs DELETE on source.
Copy of a new destination assigns the caller's sub (service_role may preserve
source ownership). No cross-project/bucket copy. OWNER_ONLY listing filters by
stored metadata before returning results, including folders; cursors advance
through engine pages, so a page may be empty with a next cursor. Search is a
bounded filter, not a full bucket index. This model is not arbitrary SQL/RLS,
does not provide groups or per-object ACLs, and does not make move transactional
across its copy/delete steps. A failed move can leave both complete source and destination; callers should reconcile before retrying.

## Streaming, capabilities and multipart

The engine is not publicly exposed yet, so uploads always traverse gateway →
agent → engine. Signed links never redirect to S3. Capabilities are HS256 tokens
signed with the current project JWT secret, bound to project, bucket, exact path,
method, owner, MIME type and byte length. Default TTL 60 seconds; downloads max
604800 seconds, uploads max 3600 seconds. Key rotation invalidates them through
the same directory invalidation/short-TTL mechanism as Data API keys. Policies
are checked again on consumption. Download links are replayable until expiry;
upload use is protected by an object lock and atomic replacement, not advertised
as exactly-once delivery. No bearer/capability token is put in logs.

Engine multipart uploads are invisible until complete. Even single uploads use
an engine multipart transaction, with a zero-byte special case. Gateway and
agent enforce the declared size while streaming; disconnects never complete an
object. A gateway crash may leave invisible engine parts; expiring session cleanup
aborts them. Existing complete objects remain intact until an atomic replacement.

The internal streaming request is signed using the normal timestamp/nonce HMAC
over method, path and empty control body. Its path binds a base64 metadata envelope.
Each data frame (at most 64 KiB) also has a sequence-bound HMAC derived from the
shared secret and request signature, followed by an authenticated terminal frame.
The agent verifies frames before forwarding bytes. This avoids hashing/buffering
a 1–5 GB body before authorization and detects tampering, truncation and reordering.

Sessions/reservations/locks live in Redis, not gateway process memory. Multipart
resumes across gateway restarts for 24 hours; received part numbers/ETags and
expected lengths are recorded. Upload part retries are idempotent. Part size is
16 MiB by default, minimum 5 MiB except the last part, at most 1000 parts and 5 GiB
per object. Starter total remains 1 GiB, Dedicated 20 GiB; configured bucket/file
caps can be lower. Concurrent sessions: Starter 20, Dedicated 200; clients default
to three concurrent parts. The SDK exposes resume state so callers can retain it.

## Quotas, abuse and observability

Validate MIME, size, file cap, bucket and project quota before issuing capabilities
or starting multipart, and recheck consumption. Redis atomically reserves bytes
per project/bucket while engine quotas remain a final backstop. Legacy direct S3
clients can race gateway reservations; this limitation is explicit, and engine
quota plus post-upload checks prevent persisting an over-quota gateway object.
Failed streams release reservations and locks; multipart retains them until abort,
complete or expiry. Storage rate limits are configurable per project/key, independent
of REST. Control bodies max 64 KiB, batch delete max 100, streams max 5 GiB, and
bounded request deadlines. Public downloads use aggregated counters, not an audit
row per read. Mutation/sign events contain operation, bucket ID and sizes only;
no path, signed URL, JWT or object data. Gateway/agent request serializers redact
the storage path and omit all queries, headers, bodies and response URLs.

Policies are managed only by OWNER/ADMIN via dashboard API. The test-as panel
uses the same shared policy evaluator and an agent HEAD for stored ownership;
its verdict is advisory (policies/objects can change before a real call).


The gateway-to-agent upload transport uses Node HTTP/HTTPS writable pipelines,
with frame-level backpressure. An initial 1 GiB proof exposed whole-transfer
memory growth in the fetch upload transport; the final proof uses the native
pipeline. Engine responses are bounded to 64 KiB. Completed quota reservations
are retained for 10 seconds while Garage usage counters settle. Process death
can retain an invisible upload's reservation until its 24-hour expiry; the agent
aborts a single upload when its upstream socket is lost. The expiry worker retries
cleanup while the agent is unavailable. There is a small unavoidable crash window
between engine multipart creation and saving its ID; project/bucket deprovisioning
sweeps engine multipart uploads too. This is not an exactly-once protocol.
