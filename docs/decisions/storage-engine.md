# Storage engine for per-project buckets

Status: accepted (2026-11-05). Image: `dxflrs/garage:v2.1.0` (pinned, never `:latest`).

## Context

One VPS (8 vCPU, 32 GB) shared with the Postgres instances, per-project buckets behind an S3 API,
a small team, a second node later. Needs: multipart, presigned URLs, CORS for browser uploads,
per-key access scoped to chosen buckets, per-bucket quotas, low memory, a license we can live with,
and a project that is still maintained.

## Options

| | MinIO (community) | Garage | SeaweedFS | Ceph RGW |
|---|---|---|---|---|
| License | AGPLv3 | AGPLv3 | Apache-2.0 | LGPL-2.1 |
| Maintenance (checked 2026-11) | Community repo put in maintenance mode on 2025-12-03 and later archived as "no longer maintained"; no official images or binaries for the community edition since 2025-10; security fixes only "case by case". Forks exist but are not ours to trust yet | Active (Deuxfleurs), regular 1.x and 2.x releases | Active | Active (Ceph) |
| S3 coverage | Best | Core API: multipart, presigned (SigV4), CORS, per-key per-bucket read/write/owner | Good, but IAM/identity via a separate config; bucket quotas exist through a different mechanism | Full, including bucket policy and user quotas |
| Per-bucket quota | Yes (admin) | Yes: max size and max objects per bucket (best effort, see below) | Collection-level quota via admin/filer config | Yes (user and bucket quota) |
| Scoped keys | Policies | Native: key + bucket + {read, write, owner}; no policies needed | Per-identity actions on buckets | Full IAM-like |
| Anonymous (public) reads | Bucket policy | None natively over S3; "website" mode per bucket (anonymous GET on a separate port) | Public via config | Bucket policy |
| Footprint | ~300 MB+ idle | **~30-60 MB idle**, single static binary, one container | Several processes (master, volume, filer, s3) | Multi-daemon, GBs; built for clusters |
| Operations | Simple | Simple: one container, one admin HTTP API, layout step for a single node | Moderate | Heavy for one VPS |
| Second node | Distributed mode needs a fresh deployment | Built for it (geo-distributed, replication factor 2-3) | Yes | Yes |

## Decision

**Garage.** It is the only option that is both small enough to sit next to the databases on one
VPS and designed to grow to a second node without a rewrite. Its model matches ours directly:
a key is granted `read` / `write` on specific buckets, so "PROJECT_ALL" and "BUCKET_LIST" keys
are just different grant sets, and a key can never reach a bucket it was not granted. MinIO is
rejected because its community edition is no longer maintained or published. SeaweedFS and Ceph
are more machinery than this use case needs.

## What Garage cannot do, and the workaround

1. **Quotas are best effort.** Garage counts bytes asynchronously, so a burst of parallel uploads
   can overshoot a quota slightly. Workaround, in layers:
   - the engine quota on every bucket is set to the **smaller of the bucket limit and what is left
     of the project's plan total**, and is recomputed whenever usage is refreshed;
   - the API checks `usage + file size` against the bucket and plan limits **before signing** an
     upload URL;
   - the upload URL signs the exact `Content-Length`, so the engine rejects any other size;
   - a reconciliation job refreshes usage every minute; when a project is over its plan total the
     engine quota of its buckets is set to the current size, a hard stop for further writes.
   The worst case is a bounded overshoot by the uploads already signed (5 minute links).
2. **No bucket policies, no anonymous access over the S3 port.** Public buckets use Garage's
   per-bucket website flag as the engine-level marker, and the agent exposes a signed
   `public-object` endpoint that serves an object only if the bucket has that flag. The proxy
   (Prompt 15) fronts it with the stable public URL. Private buckets are only reachable with
   signed URLs or a key.
3. **No size or MIME condition in presigned PUT.** Size is bound through the signed
   `Content-Length`; the MIME type through the signed `Content-Type`. Both are validated by the
   API before signing.
4. **Single node needs a layout.** The agent assigns and applies one on first start.

## Interface

The agent talks to the engine only through `StorageDriver`
(`apps/agent/src/storage/storage-driver.ts`): bucket create/delete, quota, public flag, CORS, key
create/grant/revoke, usage, list/delete/copy objects, presign, multipart. `GarageDriver` is the
only implementation. The API never sees engine terms or credentials.

## Migration path

- **Another S3 engine on the same node** (for example a MinIO fork or SeaweedFS): write a new
  `StorageDriver`, start the new engine, copy buckets with `rclone sync` per bucket (names are
  stable `spx-<ref>-<random8>`), flip `STORAGE_ENGINE`. Keys are re-created from the stored
  ciphertext secrets by the driver; clients keep their key id and secret.
- **Second node:** add the node to the Garage cluster layout and raise the replication factor;
  buckets and keys replicate with no API change. Until then `replication_factor = 1` and the
  named volume plus the regular host backup is the only copy: object data is **not** part of
  project backups.
- **Leaving Garage:** buckets are plain S3, so `rclone` to any S3 target works.

## Security notes

### Server-side S3 access

Create a bucket-scoped storage access key in the dashboard's Storage > Access keys tab.
Use that key's ID and secret, the bucket's backend name, and the S3 endpoint shown in
the dashboard with an S3 client. These are storage keys, not the Data API anon/service_role JWTs.
For example with AWS CLI (installed separately; no PG Pilot CLI is provided):

```sh
# Set AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY privately in the environment.
aws --endpoint-url "$SPERNIX_S3_ENDPOINT" --region us-east-1 s3 ls "s3://$SPERNIX_STORAGE_BUCKET/"
aws --endpoint-url "$SPERNIX_S3_ENDPOINT" --region us-east-1 s3 cp ./photo.png "s3://$SPERNIX_STORAGE_BUCKET/photo.png"
```

Choose path-style addressing in SDKs and limit keys to the operations and buckets they need.
These calls go directly to S3 and do not imply project-key storage gateway routes exist.

- Garage listens on `127.0.0.1` only (S3 3900, admin 3903); public access comes through the proxy.
- The admin token and RPC secret come from the agent environment; only the agent holds them.
- Data lives on its own named volume (`spernix-storage-garage-data`) on the Docker data network.

## Known limit: multipart size is announced by the client

The API checks size, file type and quota when a multipart upload starts, using the size the
client announces. The parts that follow are signed with exact lengths, but the engine does not know
the announced total, so a client can start an upload as "40 MB" and send more parts. What still holds:

- the engine quota of the bucket (always at most the plan total) refuses writes past the limit, and
- on completion the API reads the real size and deletes the object when it exceeds the bucket's
  largest-file setting (the request then fails with 413).

What it does not give: an exact per-file cap enforced while bytes arrive. Abandoned multipart uploads
are aborted when the bucket is deleted.
