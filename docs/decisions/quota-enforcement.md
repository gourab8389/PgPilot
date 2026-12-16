# PostgreSQL storage quota enforcement

Status: design recorded before implementation, 2026-11-19. Agent-only database access; no deployment.

## Security boundary

The current database default is a soft guard because a tenant can BEGIN READ WRITE. Revoking INSERT/UPDATE from a table owner alone is also insufficient: owners can grant privileges back. At enforcement, detach the tenant login from its NOLOGIN owner role and any other memberships, reset its default role, terminate tenant/connector sessions, revoke growth privileges on user objects and database/schema CREATE/TEMP, and retain only pre-existing read/cleanup access. Data API roles and PUBLIC grants are covered as well. Disable user SECURITY DEFINER elevation for the duration, recording its original setting, so tenant functions cannot regain owner access. Object ownership remains unchanged and objects are not made superuser-owned.

A superuser-owned, inaccessible `spernix_quota` schema holds a durable undo journal. An advisory transaction lock serializes enforce/lift across agent processes. Journal, ACL changes, membership/default-role changes and database setting commit atomically. A crash before commit rolls back; a crash after commit leaves a durable guarded state. Repeating enforce does not overwrite the original snapshot. Restore replays only original grants/settings, including grant options and role-membership options, and ignores objects deliberately dropped in the meantime. Never silently re-provision memberships over a guarded tenant.

## Cleanup and limits

Keep SELECT, DELETE and TRUNCATE where the tenant previously had them. The database default stays read-only as a secondary layer; the restricted login receives an explicit read-write session default for cleanup. BEGIN READ WRITE is therefore permitted, but INSERT/UPDATE/CREATE and SET ROLE owner remain denied by privileges. RLS still applies to the restricted login: do not grant global BYPASSRLS. A structured admin cleanup action validates catalog table names and permits only VACUUM (ANALYZE), TRUNCATE or DROP of a selected table. It never accepts SQL.

PostgreSQL has no independently grantable DROP privilege. Allowing arbitrary raw DROP as an owner would also restore the ability to re-grant writes. Decision: raw SQL DROP is denied while guarded; DROP remains available through the scoped, permission-checked structured cleanup action with exact typed table confirmation. TRUNCATE remains available in SQL. DELETE and ordinary VACUUM can free reusable space without reducing allocated file size. Report actual pg_database_size afterward; no automatic VACUUM FULL, table rewrite or blocking shrink. VACUUM is explicit and bounded, not run in a transaction.

This is privilege enforcement for managed roles, not a hard physical filesystem quota. Admins/backups/transfers, catalog/WAL/temp spill, already-running transactions and writes between measurements can consume space. Malicious extension/native code and superusers are outside the tenant boundary. Dedicated hard disk caps would require filesystem/volume-level limits; shared PostgreSQL cannot provide an exact per-database byte cap. Guard operations must not alter unrelated tenants.

## Sampling, grace and recovery

Keep the ordinary 60-second cadence; add a throttled 10-second pass for projects at or above 95% and for guarded projects, with per-project in-flight exclusion. Quota raises measure and restore immediately; otherwise lifting happens in the next 10-second pass once allocated size is below the nominal limit. Grace uses existing QUOTA_GRACE_PERCENT and will be reported against measured bulk-writer overshoot; no claim of zero overshoot. Fail closed if restoring a journal fails. Record only counts/state in audit and logs, never SQL values or credentials.

## References

[PostgreSQL privileges](https://www.postgresql.org/docs/17/ddl-priv.html) distinguishes ownership rights from grantable privileges. [Role membership](https://www.postgresql.org/docs/17/role-membership.html) and [GRANT](https://www.postgresql.org/docs/17/sql-grant.html) document SET/INHERIT/ADMIN options. [Session settings](https://www.postgresql.org/docs/17/config-setting.html) explains why existing sessions must be terminated when role/database defaults change.

## Measured grace decision

A real, bounded 80,000-row burst between 10-second samples overshot a synthetic allocated-byte threshold by **82.74 MiB** on both Starter and Dedicated. Burst durations were 2,636 ms and 4,965 ms. The threshold used the prior explicit 2% allowance; these are small test thresholds, not a claim that a production 2 GiB database was filled. No percentage can bound an arbitrary writer between polls. Therefore the new default QUOTA_GRACE_PERCENT is **0**, avoiding intentional delay beyond the nominal cap. Existing explicit environment settings are preserved. Provision physical headroom separately; 82.74 MiB is a measured example, not a worst-case reservation guarantee. A fast writer beginning below 95% can cross the threshold before the next ordinary sample. Existing guarded state survives API/agent restarts, but new enforcement depends on the API reconciler being available.
