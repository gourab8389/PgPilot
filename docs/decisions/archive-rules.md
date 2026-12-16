# Scheduled archive rules

Design recorded before implementation, 2026-11-19. API schedules metadata; only the existing agent transfer engine copies, verifies or deletes database rows. No parallel copy path, AI feature or deployment.

## Rule and authorization

Rules belong to a source project and organization. Reuse transfer selections with explicit date columns on age-filtered tables; SKIP/FOLLOW and FK closure retain manual semantics. Capture one run-start instant and derive fixed UTC older/newer cutoffs from it. Optional newer-than days must exceed older-than days (for example, newer than 90 days and older than 30 days). Preview includes the complete FK-expanded count and quota estimate. A maximum row limit is checked again inside the agent after actual selection, before any target batch.

Choose an existing same-organization/same-node target or provision a dedicated archive project for that rule through normal ProjectsService creation. The latter is created on demand at rule creation, after successful preview; it is not shared implicitly with another rule. New targets use the existing schema-clone path. Extra quota may rise only with an explicitly enabled rule option and a saved per-rule ceiling within MAX_EXTRA_QUOTA_GB.

MOVE creation/updates require a current preview and exact typed source name plus backup acknowledgement. Preview receipts live briefly in Redis and bind actor, source and normalized configuration; editing invalidates them. Authorization is stored on the rule, not inferred from its name. Re-check the creator's current owner/admin membership and verified account before each run. Pausing stops future runs; cancellation of an active run uses existing transfer cancellation. Deleting a rule requests cancellation of its active runs before detaching history.

## Slots and concurrency

Each run is a normal DataTransfer with trigger=SCHEDULED and ruleId. Deterministic UUIDs derive from rule and UTC slot; a database unique rule/slot constraint is the final idempotency boundary. Transaction locks serialize due-rule claims across API replicas. Source/target project row locks and the existing active-transfer check prevent conflicts with manual transfers. A per-node scheduled concurrency cap is checked under a shared database advisory lock. One active run per rule is independently enforced. If several slots were missed, enqueue one catch-up run and advance nextRunAt to the next future slot. No catch-up storm.

DAILY uses hour UTC; WEEKLY additionally uses ISO-style weekday 0=Sunday through 6=Saturday; MONTHLY uses day 1-28 to avoid nonexistent dates. Schedules never use the browser's timezone. Run-now uses a unique explicit slot but observes the same locks and limits. Freeze cutoff, selections, options, quota ceiling and MOVE authorization in the run's options rather than rereading mutable rule settings during a copy.

## MOVE and failure handling

TransfersService already verifies rows, requests PRE_TRANSFER source backup, waits for COMPLETED, and then calls agent confirmation. Scheduled authorization replaces only the second human interaction; it cannot bypass verification, backup completion, fingerprint/FK rechecks or transactional source deletion. Deleted/missing rules or lost authorization cannot auto-confirm. A failed or tampered run deletes nothing; committed copied target batches retain the manual failure semantics.

Each terminal scheduled run is handled once transactionally with its rule outcome, failure counter, archive audit and durable notification outbox. Reset failures on success; auto-pause after configured N failures. Email current owners/admins completion counts, failure and auto-pause summaries without SQL, row values, keys or raw driver errors. Durable outbox delivery retries with a lease; at-least-once email on a crash after SMTP acceptance is documented. Rule deletion preserves transfer reports using nullable ruleId.

## Limits and interfaces

Defaults: ten rules/project, two scheduled runs/node, three failures before pause, one-hour runtime ceiling, ten-second polling. Validated API environment variables make these adjustable within bounded maxima. Runtime expiry requests existing transfer cancellation rather than deleting journals externally.

Archive read: OWNER/ADMIN/DEVELOPER. Manage: OWNER/ADMIN. CRUD, preview, per-rule dry-run/run-now/pause/resume/runs stay organization scoped. Rule list shows next slot and last result; history links to existing transfer reports. The wizard makes fixed target, UTC schedule, age cutoffs, FK expansion, quota policy and MOVE confirmation visible. Archived data lives in another project and cannot be joined directly with live data.

## Implementation and proof, 2026-11-24

Reviewed the committed scaffold first: it provided schema/migration, DTOs, permissions and scheduling helpers, but no working scheduler/controller/tab. Completed those pieces using TransfersService and TransferEngine. No new dependencies. The schema migration was already part of Step 0/1 history and was not recreated.

COPY defaults to SKIP for repeatable rules. Explicit FAIL/UPSERT retain manual semantics. Preview receipts last 900 seconds, are actor/configuration bound and single use. Bounded auto-quota preview rejects estimates above the saved ceiling before provisioning. A race at the last available rule slot compensates a newly created unused archive project through normal deprovisioning. Existing target projects are never compensation targets.

The scheduler advances a missed slot once and freezes cutoff at claim time. A transaction advisory lock covers node capacity; sorted source/target project row locks coordinate with manual transfers. Deletion and outcome settlement lock rule before run. Unique rule/slot plus the partial active-run index remain independent database boundaries. Email delivery is at least once: a crash after SMTP acceptance but before acknowledgement can duplicate a counts-only notification. SMTP leases prevent ordinary simultaneous delivery; counters/audits settle once.

The agent enforces FK-expanded maxRows before copy and applies the smaller scheduler/agent runtime ceiling, including resumed/awaiting-confirmation work. Hardened quota guards permit verified MOVE cleanup; legacy database read-only settings without the durable privilege guard still refuse cleanup. No privilege grants or guard implementation were changed.

API proof: archive plus existing manual-transfer suites passed **24 tests** against PostgreSQL/Redis. This includes two independently booted/listening Nest API instances racing the same missed slot, exactly one deterministic DataTransfer, no overlap, preview/typed MOVE/RBAC/scoped-404/audit checks, failure settlement and automatic pause, and counts-only notification content. Agent Docker proof passed the FK-expansion row-cap case with unchanged source and an empty target. Web production build passed. Full browser, real scheduled verification-failure and cleanup proof belong to Step 5.

Endpoints under `/v1/orgs/:orgId/projects/:projectId/archive-rules`: GET/POST base; POST preview; GET/PATCH/DELETE :ruleId; POST :ruleId/dry-run, run-now, pause, resume; GET :ruleId/runs. Read endpoints require archive.read; all mutations and previews require archive.manage. Every route additionally checks organization scope and verified email. Transfer report deep links accept `?run=<uuid>`.

Existing API environment defaults: ARCHIVE_MAX_RULES_PER_PROJECT=10, ARCHIVE_MAX_CONCURRENT_PER_NODE=2, ARCHIVE_FAILURE_PAUSE_THRESHOLD=3, ARCHIVE_RUN_TIMEOUT_MS=3600000, ARCHIVE_POLL_MS=10000. No local environment file was edited.
