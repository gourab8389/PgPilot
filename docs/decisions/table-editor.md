# Table editor

Status: design written before implementation. Scope is the project Table Editor; no archive rules, AI or deployment.

## Runtime and trust boundary

Web -> organization-scoped API -> HMAC agent -> tenant database. Extend the existing QueryRunner with a managed-session callback, using its existing connection helper, query application name, soft/hard cancellation deadlines, row/byte limits and QueryService limiter. Both the SQL editor and structured editor use that runtime. Table code never obtains admin credentials or opens a second connection path; it runs as the project role and respects PostgreSQL RLS/default read-only state. Only safe SQLSTATE/operation identifiers are returned for failures; driver DETAIL and notices containing values are not logged or audited.

## Cells, identity and staged writes

Values cross the editor protocol as PostgreSQL text strings or SQL NULL. This preserves numeric/bigint precision and JSON source text. Empty text is distinct from NULL. Omitted insert properties use database defaults; DEFAULT is an explicit cell sentinel. Generated columns are not writable. Existing identity values are shown read-only; new identity cells use their default unless a BY DEFAULT identity permits explicit input. Text, integers, numeric, bool, date, timestamp/timestamptz, JSON/JSONB, UUID, arrays and enums have typed editors/validation; bytea uses hexadecimal PostgreSQL text. Geometry, composite and unrecognized extension types are read-only. JSON/array editors preserve text and validate it without converting decimal values into JS numbers. Inline display is clipped; expansion is limited to 64 KiB per editable cell. Requests and responses have hard byte caps.

Stage changes locally and review before apply. Apply at most 5,000 operations in one transaction. Each existing row has its original primary-key tuple and an opaque SHA-256 version over its canonical whole-row representation. UPDATE/DELETE compare both primary key and version in WHERE. A zero match is a conflict and rolls everything back, including prior inserts. PKs are never replaced by ctid. Overwrite is an explicit caller choice after a conflict; it bypasses the version comparison, not permissions or RLS. Operation results are returned only if the transaction commits. SQL previews contain placeholders for row values, not interpolated literals.

Tables without a primary key are read-only, with a bounded first-page sample and an Add primary key action. Composite keys are supported. Copy/paste uses tab/newline-separated values in the loaded grid, with a separate NULL action. Foreign-key pickers search actual referenced tables using catalog-validated columns, parameterized ILIKE and a 50-row cap.

## Pagination and saved views

Primary-key keyset pagination is the default. Custom sort appends primary-key tie breakers and explicitly handles NULLS LAST. Cursor values are bounded structured parameters. No OFFSET is used for large tables. Selected/hidden columns retain separate primary keys and version tokens. Estimates come from pg_class; exact count is opt-in and timeout-limited. The browser keeps a bounded row window and virtualizes DOM rows; page navigation keeps cursor history. Mobile is a card list with a read-only row detail panel.

Views (filters, sort, visible/order/width settings) are stored per user/project/table in metadata, not in audit. Filters support eq, neq, gt, gte, lt, lte, like, ilike, in, is null and is not null; all literals are parameters.

## Structure and history

Existing identifiers must match the catalog and are escaped with pg.escapeIdentifier. New names are restricted to ordinary PostgreSQL identifier syntax and 63 bytes, excluding system/internal namespaces. New types are an explicit built-in type list or a catalog enum. Defaults are structured literal/now/uuid options, not arbitrary SQL. Create/rename/drop tables; add/type/default/nullability/rename/drop columns; primary/foreign/unique constraints; btree/hash/gin indexes; constraint/index drops; and RLS enablement are server-generated. Preview includes canonical SQL, warnings and a hash. Apply rebuilds the plan and checks its hash against the current catalog. Table/column drops require the exact typed name. No implicit CASCADE is generated.

Ordinary DDL runs in one managed transaction. PostgreSQL forbids CREATE INDEX CONCURRENTLY in a transaction: an explicitly concurrent index is a single-operation exception, runs without a transaction on the same managed runtime with session deadlines, and warns about non-atomic behavior and possible invalid indexes after cancellation. Other operations cannot be bundled with it. Type rewrite/locking and destructive changes are called out. Defaults appear in privileged schema SQL previews/history as requested, but are never placed in application logs or audit.

SchemaChange metadata records actor, timestamp, project, structured operation summary, generated SQL text, success and safe error code. History is readable with query.read and can be exported as migration SQL. Failed statements are commented in migration exports. Saved views use a separate per-user model.

## Streaming import and export

CSV follows quoted RFC-4180 fields, doubled quotes and embedded newlines; JSON Lines is one object per line. CSV empty-field behavior is an explicit NULL/empty choice; an unquoted NULL marker can be selected. Mapping comes from file headers to catalog columns. Omitted fields use defaults. Unsupported/generated mappings are rejected. Input is capped at 128 MiB, cells at 64 KiB and errors at the first 100, with counts retained for the whole parse. Conflict strategies are insert-only, skip and upsert.

The API forwards a backpressured binary body, never a buffered JSON file. Reuse the existing authenticated frame codec: HMAC-sign bounded metadata, then authenticate every 64 KiB body frame and the terminal size. The agent authenticates metadata in the existing guard and decodes frames before parsing; no plaintext upload is written to agent/API files. COPY feeds a temporary staging table inside the existing managed transaction. Validation uses PostgreSQL input validation and constraints; invalid input prevents any target mutation. Import run revalidates rather than trusting dry-run output. A failed merge rolls back all rows. Parameterized, bounded query batches are used where defaults or conflict handling require them.

CSV/JSONL export streams through API from the managed agent runtime, using the current filter or whole table. Export is a dedicated bounded streaming operation rather than building one unbounded result array; count/byte/deadline caps and client cancellation still apply. Reports/audit contain counts only. Browser downloads may use a Blob for small results; large output is streamed to a download.

## Permissions and quota

query.read permits viewing, lookup, export and schema metadata/history. query.write permits staged row mutations/import. schema.manage is new for OWNER, ADMIN, DEVELOPER; VIEWER remains read-only. API methods enforce active organization-owned projects, rate limits and permissions independently of the UI. Quota read-only metadata disables writes/import/DDL, and the runtime also respects the actual database setting. Do not silently override the soft quota guard. PostgreSQL deletes remain blocked under it.

Audit actions: table.rows_changed, table.created, table.altered, table.dropped, table.imported, table.exported. Only table identifier, operation type and counts appear in audit; no row values, raw filters or SQL literals. History SQL is private metadata, not an audit payload.

## Validation plan

Real Starter/Dedicated PostgreSQL tests cover every structured operation, type fidelity, composite keys, no-PK denial, injection, conflicts/atomic rollback, import validation and quota guards. API tests exercise roles, confirmation, audit redaction and organization scoping. Browser proof covers staged CRUD, conflicts, structure, import/export, ER, history and Viewer restrictions, plus axe/theme/mobile screenshots. Performance proof uses a million-row fixture, 5,000-change transaction and a 500,000-row streamed import with measured first-page/filter latency and browser/agent memory. Finish with the explicitly requested development purge and Compose shutdown, preserving unrelated stacks and retained volumes.
