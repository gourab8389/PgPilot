# Project-to-project data transfer

Status: implemented; this decision was written before the engine. No scheduled archive rules or deployment.

## Boundary and modes

Only the agent opens PostgreSQL connections. Use the existing pg and pg-copy-streams dependencies, direct loopback connections to managed instances, and backpressured COPY streams. A helper container would add process, credential and networking overhead without improving isolation here. No row stream crosses the API/browser and no plaintext row dump is written to the agent filesystem. PostgreSQL's own source/target tables remain ordinary database storage; this is not a new blanket disk-encryption guarantee.

COPY retains source rows. MOVE first performs the same copy and verification, takes an encrypted automatic PRE_TRANSFER source backup, and waits for a second typed source-name confirmation before source deletion. The initial MOVE confirmation authorizes preparation only. Verification failure, incomplete backup or cancellation prevents deletion. The UI must make both confirmations explicit.

Targets are either a normally provisioned new project with a streamed schema-only clone or an existing compatible project, always in the same organization. The current agent owns local instance coordinates, so the initial implementation requires the same node. Cross-node targets must be rejected explicitly, never silently routed through the API. Source and target must be distinct and ACTIVE. Only one active transfer per source; prevent competing writes from other transfers to the same target too.

## Selection, dates and dependencies

Read tables, columns, primary keys, generated/identity attributes and foreign keys from pg_catalog. User input is a structured selection, never SQL. Every supplied identifier must match the catalog and is quoted with pg.escapeIdentifier. Internal schema names are reserved and excluded. Tables without primary keys and unsupported large-object/extension types are reported in dry run and rejected when selected, rather than silently lossy copying.

The whole-project selection means all supported user tables. Selected-table operations seed rows with ALL or a date interval; FOLLOW seeds no rows and follows selected parent keys; SKIP remains excluded. Timestamp/date filters are **from inclusive, to exclusive**. Inputs are explicit ISO-8601 instants (UTC for timestamps) or ISO dates for date columns; NULL dates are excluded from a filtered seed. The UI explains UTC and half-open boundaries.

Build a dependency graph. Expand selected parent rows to their children and optionally include referenced parent rows (AUTO); REQUIRE_EXISTING instead verifies referenced parents in the target. Expansion may include descendant rows outside a seed's date range and is visible in the dry run. Auto-included ancestors do not themselves seed sibling subtrees. An explicit skipped dependency cannot silently be moved. Iterate closure to a fixed point so self-references and cycles converge. Load parents before children; strongly connected components require session-local trigger suppression or genuinely deferrable constraints. After a suppressed load, explicitly validate transferred foreign-key relationships before success.

## Streaming, conflicts and durable progress

Use a REPEATABLE READ READ ONLY source snapshot for the row selection and copy. Stream bounded primary-key batches into a target staging table, then merge within a target transaction. COPY text format lets PostgreSQL encode bytea, arrays, JSON and escaping correctly without loading result sets in Node memory. Exclude generated columns; preserve identity values with OVERRIDING SYSTEM VALUE. Throttle by bytes and configurable batch size, with a maximum duration and bounded connection/statement/lock timeouts.

Existing-target strategies are FAIL, SKIP existing primary keys, and UPSERT non-key writable columns. Track skipped conflicts explicitly. MOVE must not delete a differing row skipped in the target. Reset selected sequences safely above loaded maxima, and warn users to avoid independent target sequence allocation during the operation. Target triggers are suppressed only in the agent's own transaction where privileged; if suppression is unavailable, reject unsupported cycles and disclose trigger behavior instead of silently changing global settings.

Store job options, phase, counts and checkpoints durably. Source snapshot key/fingerprint journals and target batch-commit markers live in an admin-only internal database schema, not in browser/API responses or logs. Target markers commit atomically with their batch; retrying a committed batch is idempotent even if the agent died before recording its source-side checkpoint. On restart, resume only if persisted selected source rows still match their snapshot fingerprints. Otherwise fail cleanly with copied target rows retained and no source deletion; a lost MVCC snapshot must not be called unchanged. Application inserts outside the selected key set are not copied retroactively.

## Verification and MOVE

Compare selected row counts, a deterministic checksum over ordered primary keys, and full-row SHA-256 fingerprints. Full-row verification is required for MOVE so tampering with a non-key value cannot evade deletion protection. No row values or key lists are emitted in logs, audit events or reports; only counts, timings, phase and aggregate checksums.

After copy verification, request an encrypted PRE_TRANSFER backup through the existing backup pipeline. Bind its completed record to this transfer and source project. Active MOVE backups cannot be manually deleted or expired by retention while their transfer is active. A second typed confirmation calls an additional confirm-move endpoint only after that backup completes. The agent accepts deletion authorization only over the signed internal channel; the API validates backup state and permissions afresh.

Re-check both the current source fingerprints and current target fingerprints before deletion. Acquire source table write locks in a deterministic order and re-check FK closure, so a newly inserted child cannot be deleted through a cascade or left orphaned. Delete only the verified keys, in reverse dependency order and bounded SQL batches. Use one source deletion transaction: cancellation/error rolls the deletion phase back. Changes to selected source rows abort deletion rather than deleting an application's newer update. Concurrent inserts outside the selection remain. Normal DELETE does not necessarily shrink pg_database_size; quota recovery may require more allocation or explicit PostgreSQL maintenance. The brief delete phase can block writers; copy does not acquire source write locks.

## Limits, quota and cancellation

Default database quota is 2 GiB for either tier; file quota is 2 GiB Starter / 20 GiB Dedicated. Each extra GiB independently increases both limits. Check target headroom during dry run and before batches; offer quota adjustment in the wizard. An estimate is not a reservation against independent application writes.

Bound duration, batch size and throughput through validated configuration. Cancellation is durable and checked between batches, and active COPY queries are cancelled by the agent. Already committed COPY batches remain. A deletion transaction in progress is rolled back on cancellation. Cancel after final commit cannot undo a completed operation. Remove row-key journals when a terminal status is fetched, retaining aggregate durable reports; failed cleanup is retried on a later status fetch. PostgreSQL can retain freed disk pages until reuse or maintenance; never treat them as customer tables or include them in schema clones.

## PostgreSQL quota caveat

ALTER DATABASE SET default_transaction_read_only and terminating tenant sessions provide the requested default write guard. SET ROLE alone does not reset a database default, but an ordinary PostgreSQL user can explicitly override a user-settable transaction default with SET or BEGIN READ WRITE. This is therefore a soft application quota guard, not an adversarial hard disk quota. Deletes are blocked by the default too; increase quota before trying to delete, including MOVE cleanup from a limited source. Do not claim PostgreSQL role tricks are an arbitrary-SQL sandbox.


## Implementation references

The snapshot and read-only semantics follow [PostgreSQL SET TRANSACTION](https://www.postgresql.org/docs/17/sql-set-transaction.html). Read-only transactions may modify existing temporary tables, but may not create them; selection tables must therefore be created before starting the snapshot. Data uses [COPY STDIN/STDOUT](https://www.postgresql.org/docs/17/sql-copy.html), not server filenames or PROGRAM. The existing [pg-copy-streams](https://github.com/brianc/node-pg-copy-streams) supports stream.pipeline backpressure and CopyFail on an interrupted COPY FROM.

## Explicit compatibility restrictions

Always-enabled / replica-enabled triggers and rewrite rules are rejected because session replication mode cannot suppress their side effects. Missing primary keys and PostgreSQL large-object references are rejected; other COPY-incompatible extension types fail safely with source rows retained. Schema cloning requires matching PostgreSQL major versions. Selected sequences are advanced to at least the current sequence value and the loaded maximum; avoid independent target sequence allocation while transferring. Reports survive soft deletion, with ordinary metadata retention cascading them only when a project is physically removed.
