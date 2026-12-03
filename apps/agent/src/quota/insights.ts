import { escapeIdentifier as qi, type Client } from 'pg';
import type { StorageInventory, StorageTableSize } from '@pg-pilot/types';

/** Bounded catalog/statistics and aggregate-only sampling. No row values leave the database. */
export async function storageInventory(c: Client, owners: string[]): Promise<StorageInventory> {
  await c.query('BEGIN READ ONLY');
  try {
    await c.query(
      "SET LOCAL statement_timeout='5s'; SET LOCAL lock_timeout='500ms'; SET LOCAL timezone='UTC'",
    );
    const result = await c.query(
      `SELECT c.oid::text,n.nspname AS schema,c.relname AS table,c.relkind,
      coalesce((SELECT json_agg(a.attname ORDER BY a.attnum) FROM pg_attribute a WHERE a.attrelid=c.oid
        AND a.attnum>0 AND NOT a.attisdropped AND a.atttypid IN ('date'::regtype,'timestamp'::regtype,'timestamptz'::regtype)), '[]') AS dates,
      sizes.*
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      CROSS JOIN LATERAL (SELECT sum(pg_relation_size(p.oid))::text AS data,
        sum(pg_indexes_size(p.oid))::text AS indexes,
        sum(CASE WHEN p.reltoastrelid=0 THEN 0 ELSE pg_total_relation_size(p.reltoastrelid) END)::text AS toast,
        sum(pg_total_relation_size(p.oid))::text AS total,
        sum(coalesce(s.n_live_tup,0))::text AS live,sum(coalesce(s.n_dead_tup,0))::text AS dead
        FROM pg_class p LEFT JOIN pg_stat_user_tables s ON s.relid=p.oid
        WHERE p.oid=c.oid OR (c.relkind='p' AND p.oid IN (SELECT relid FROM pg_partition_tree(c.oid)))) sizes
      WHERE c.relkind IN ('r','p') AND NOT c.relispartition AND pg_get_userbyid(c.relowner)=ANY($1::text[])
        AND n.nspname NOT LIKE 'pg_%' AND n.nspname NOT IN ('information_schema','spernix_quota','spernix_transfer')
      ORDER BY sizes.total::bigint DESC,c.oid LIMIT 201`,
      [owners],
    );
    const warnings: string[] = [];
    if (result.rows.length > 200)
      warnings.push('Showing the 200 largest tables; smaller tables are omitted.');
    const tables: StorageTableSize[] = [],
      suggestions: StorageInventory['suggestions'] = [];
    const deadline = Date.now() + 5000;
    for (const [position, row] of result.rows.slice(0, 200).entries()) {
      const live = Number(row.live),
        dead = Number(row.dead),
        data = Number(row.data);
      const indexes = await c.query(
        `SELECT i.relname AS name,pg_relation_size(i.oid)::text AS bytes,
        coalesce(s.idx_scan,0)::text AS scans,d.stats_reset AS since
        FROM pg_index x JOIN pg_class i ON i.oid=x.indexrelid LEFT JOIN pg_stat_user_indexes s ON s.indexrelid=i.oid
        CROSS JOIN pg_stat_database d WHERE x.indrelid=$1::oid AND d.datname=current_database()
          AND x.indisvalid AND NOT x.indisprimary AND NOT x.indisunique AND x.indislive AND coalesce(s.idx_scan,0)=0
          AND NOT EXISTS(SELECT 1 FROM pg_constraint k WHERE k.conindid=i.oid) ORDER BY i.oid LIMIT 20`,
        [row.oid],
      );
      tables.push({
        schema: row.schema,
        table: row.table,
        dataBytes: data,
        indexBytes: Number(row.indexes),
        toastBytes: Number(row.toast),
        totalBytes: Number(row.total),
        estimatedRows: live,
        deadRows: dead,
        bloatBytesEstimate: Math.round((data * dead) / Math.max(1, live + dead)),
        cleanupAllowed: true,
        unusedIndexes: indexes.rows.map((i) => ({
          name: i.name,
          bytes: Number(i.bytes),
          scans: Number(i.scans),
          since: i.since?.toISOString() ?? null,
        })),
      });
      if (position >= 20 || !row.dates.length || Date.now() >= deadline)
        continue;
      for (const col of row.dates.slice(0, 2) as string[]) {
        // SYSTEM sampling avoids a full scan on large tables. Small/unknown tables use a bounded prefix.
        const large = live > 10000 && row.relkind !== 'p',
          pct = Math.max(0.01, Math.min(100, (5000 / Math.max(1, live)) * 100));
        const sample = `${qi(row.schema)}.${qi(row.table)}${large ? ` TABLESAMPLE SYSTEM (${pct}) REPEATABLE (18)` : ''}`;
        const counts =
          await c.query(`WITH sample AS (SELECT ${qi(col)} AS at FROM ${sample} LIMIT 10001)
          SELECT count(*)::int AS n,count(*) FILTER(WHERE at < now()-interval '30 days')::int AS old30,
          count(*) FILTER(WHERE at < now()-interval '90 days')::int AS old90 FROM sample`);
        const a = counts.rows[0],
          exact = !large && a.n < 10001;
        for (const age of [30, 90] as const) {
          const share = a.n ? a['old' + age] / a.n : 0;
          if (share < 0.25 || !a['old' + age]) continue;
          suggestions.push({
            schema: row.schema,
            table: row.table,
            column: col,
            olderThanDays: age,
            estimatedRows: exact ? a['old' + age] : Math.round(Math.max(live, a.n) * share),
            estimatedBytes: Math.round(Number(row.total) * share),
            share,
            sampledRows: a.n,
            method: exact
              ? 'Exact bounded count (at most 10000 rows); bytes proportional to row share.'
              : `${large ? 'SYSTEM block sample' : 'Bounded prefix sample (may be biased)'}, at most 10001 rows; extrapolated from live-row statistics.`,
          });
        }
      }
    }
    await c.query('COMMIT');
    return { tables, suggestions, warnings, measuredAt: new Date().toISOString() };
  } catch (error) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw error;
  }
}
