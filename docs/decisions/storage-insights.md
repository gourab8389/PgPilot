# Storage insights

Implemented 2026-11-24 as Prompt 18 Step 4. No new dependencies or environment variables.

ProjectUsageSample stores projectId, hourAt (UTC hour), sampledAt (actual measurement instant), and allocated bytes as BigInt. A composite primary key deduplicates concurrent API replicas. The existing quota measurement path records at most one sample per hour; the existing ten-second maintenance loop prunes samples older than 90 days once each hour, including when projects are paused. Samples cascade when project metadata is removed. No pre-existing history is fabricated or backfilled.

GET /v1/orgs/:orgId/projects/:projectId/storage-insights returns bounded physical table allocation, samples and estimates. GET /v1/orgs/:orgId/storage-insights returns latest recorded per-project usage, near-limit state, total allocation and total quota, with timestamps showing stale/offline measurements. Both require project.read, organization membership and no-store responses. Structured cleanup reuses POST .../storage/free-space with schema.manage; destructive TRUNCATE/DROP require the exact table name. No new cleanup SQL entry point was created.

Agent POST /v1/instances/:id/quota/insights returns metadata and aggregate counts only. It includes tenant-owned ordinary/partitioned tables, grouping physical partition children under their root once, with heap, index, TOAST and total allocation. It excludes admin journals and hidden administrator tables. The largest 200 tables are shown, with an omission notice if truncated. Index hints include valid, live, non-primary/non-unique/non-constraint indexes with zero recorded scans, their size and statistics-reset time. Zero scans do not justify automatic deletion.

Bloat is an explicitly approximate dead-tuple-space estimate: heap bytes × dead/(live+dead), based on pg_stat_user_tables. VACUUM (ANALYZE) is offered through the existing safe action and generally makes pages reusable without shrinking files. No physical bloat extension, VACUUM FULL or automatic index removal is used.

Archive candidates examine at most two supported date/time columns on the largest 20 tables within a five-second sampling budget. Small tables have an exact bounded count up to 10,000 rows; large ordinary tables use repeatable SYSTEM block sampling, bounded at 10,001 rows. Large partitioned/unknown-statistics tables use a bounded prefix, explicitly labeled potentially biased. Only aggregate age counts for 30/90 days leave PostgreSQL. Candidates require a 25% old-row share; estimated rows extrapolate live-tuple statistics and estimated bytes multiply total allocation by that share. This estimates potentially reusable allocation, not guaranteed disk reduction. FK closure is checked separately by the rule preview.

Suggestions open the existing ArchiveWizard with schema/table/date column and age pre-filled. They still require preview, current permissions, target selection and typed MOVE/backup authorization. Overview includes loading/error/empty and paused states, and the palette links to Archive and Storage insights. Viewers see metadata but no rule-management or schema-management actions.

Growth uses least-squares allocated-byte slope over the last seven days with at least 24 hours between samples. Days until limit is ceil((limit-current)/positive slope); insufficient history, flat/shrinking trends return no forecast. The UI explains that workload and quota changes can invalidate it.

No reusable chart package/component existed in this repository. A small accent-colored SVG usage chart therefore uses existing Card tokens and an accessible expandable data table, without adding a chart dependency. Timestamps use UTC; mobile tables scroll within their cards.

Validation: two real-container tier tests passed for sizes/partition grouping, hidden tables, aggregate-only suggestions, conservative index hints and guarded reads. Six API end-to-end tests passed for all roles, cross-org 404, no-store, org totals, concurrent hourly deduplication and 90-day retention. Quota and growth unit suites passed. Browser/axe/screenshots are recorded with Step 5 proof.
