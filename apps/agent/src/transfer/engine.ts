import { createHash } from 'node:crypto';
import { Writable } from 'node:stream';
import { transferThrottle } from './rate-limit';
import { pipeline } from 'node:stream/promises';
import { from as copyFrom, to as copyTo } from 'pg-copy-streams';
import type { Client } from 'pg';
import {
  TRANSFER,
  type AgentTransferRequest,
  type TransferReport,
  type TransferTableProgress,
  type TransferDryRun,
  type TransferCatalogTable,
  type TransferMode,
} from '@pg-pilot/types';
import { AgentError } from '../common/agent-error';
import {
  catalog,
  compatible,
  selection,
  keyOf,
  tableSql,
  rowHash,
  rowKey,
  joinKey,
  qi,
  ql,
  type Selection,
} from './catalog';
export type TransferConnect = (id: string, applicationName?: string) => Promise<Client>;
export type CloneSchema = (
  source: string,
  target: string,
  id: string,
  signal: AbortSignal,
) => Promise<void>;
const NS = 'spernix_transfer';
const terminal = new Set(['COMPLETED', 'FAILED', 'CANCELLED']);
const safeError = (error: unknown) =>
  error instanceof AgentError
    ? error.message
    : `The transfer failed${/^[A-Z0-9]{5}$/.test(String((error as { code?: string })?.code)) ? ' (database code ' + String((error as { code?: string }).code) + ')' : ''}. Source data was not deleted unless the deletion transaction committed; inspect the report.`;
interface Stored {
  request: AgentTransferRequest;
  report: TransferReport;
  prepared: boolean;
  cancelled: boolean;
}
const emptyTable = (s: Selection): TransferTableProgress => ({
  ...s.input,
  rowsPlanned: s.count,
  rowsCopied: 0,
  rowsVerified: 0,
  rowsDeleted: 0,
  rowsSkipped: 0,
  bytes: 0,
  status: 'PENDING',
  sourceKeyChecksum: null,
  targetKeyChecksum: null,
  sourceChecksum: null,
  targetChecksum: null,
  checkpoint: 0,
});
/** All durable row-key/fingerprint journals stay in admin-only PostgreSQL tables. */
export class TransferEngine {
  private readonly running = new Map<string, AbortController>();
  constructor(
    private readonly connect: TransferConnect,
    private readonly clone: CloneSchema,
    private readonly maxDurationMs: number = TRANSFER.maxDurationMs,
  ) {}
  private async journal(c: Client) {
    // Repeated CREATE INDEX IF NOT EXISTS still takes a table lock; polling must stay read-only.
    if (
      (
        await c.query(
          'SELECT to_regclass($1) IS NOT NULL AND to_regclass($2) IS NOT NULL AS ready',
          [NS + '.batches', NS + '.transfer_applied_ordinal'],
        )
      ).rows[0].ready
    )
      return;
    await c.query(`CREATE SCHEMA IF NOT EXISTS ${NS}; REVOKE ALL ON SCHEMA ${NS} FROM PUBLIC;
 CREATE TABLE IF NOT EXISTS ${NS}.jobs(id uuid PRIMARY KEY,request jsonb NOT NULL,report jsonb NOT NULL,prepared boolean NOT NULL DEFAULT false,cancelled boolean NOT NULL DEFAULT false);
 CREATE TABLE IF NOT EXISTS ${NS}.keys(job uuid NOT NULL REFERENCES ${NS}.jobs(id) ON DELETE CASCADE,tab text NOT NULL,pk jsonb NOT NULL,fingerprint text NOT NULL,ordinal bigint NOT NULL,PRIMARY KEY(job,tab,pk));
 CREATE INDEX IF NOT EXISTS transfer_keys_ordinal ON ${NS}.keys(job,tab,ordinal);
 CREATE TABLE IF NOT EXISTS ${NS}.applied(job uuid NOT NULL,tab text NOT NULL,pk jsonb NOT NULL,fingerprint text NOT NULL,ordinal bigint NOT NULL,copied boolean NOT NULL,PRIMARY KEY(job,tab,pk));
 CREATE INDEX IF NOT EXISTS transfer_applied_ordinal ON ${NS}.applied(job,tab,ordinal);
 CREATE TABLE IF NOT EXISTS ${NS}.batches(job uuid NOT NULL,tab text NOT NULL,checkpoint bigint NOT NULL,bytes bigint NOT NULL,PRIMARY KEY(job,tab,checkpoint));`);
  }
  async analyze(source: string) {
    const c = await this.connect(source);
    try {
      return await catalog(c);
    } finally {
      await c.end();
    }
  }
  private checkRows(request: AgentTransferRequest, items: Selection[]) {
    if (
      request.maxRows !== undefined &&
      items.reduce((n, item) => n + item.count, 0) > request.maxRows
    )
      throw AgentError.conflict(
        'FK-expanded selection exceeds the scheduled maximum rows per run. Source rows were retained.',
      );
  }
  async dryRun(request: AgentTransferRequest): Promise<TransferDryRun> {
    const s = await this.connect(request.sourceInstanceId);
    let t: Client | null = null;
    try {
      if (!(request.cloneSchema && request.targetInstanceId === request.sourceInstanceId))
        t = await this.connect(request.targetInstanceId);
      const tables = await catalog(s),
        selected = await selection(s, tables, request.tables, request.options),
        target = t ? await catalog(t) : [];
      this.checkRows(request, selected);
      if (!request.cloneSchema)
        await compatible(
          selected.map((x) => x.table),
          target,
        );
      const progress = selected.map((item) => ({
          ...emptyTable(item),
          bytes: Math.ceil(
            item.table.totalBytes * Math.min(1, item.count / Math.max(1, item.table.estimatedRows)),
          ),
        })),
        estimatedBytes = selected.reduce(
          (n, x) =>
            n +
            Math.ceil(
              x.table.totalBytes * Math.min(1, x.count / Math.max(1, x.table.estimatedRows)),
            ),
          0,
        );
      const bytes = t
        ? Number(
            (await t.query('SELECT pg_database_size(current_database())::text AS n')).rows[0].n,
          )
        : 8 * 1024 * 1024;
      const warnings = [
        ...new Set(tables.flatMap((x) => x.warnings)),
        'Dates seed selection. Foreign-key closure can include related rows outside the date range.',
        'Target triggers are suppressed during load. MOVE requires a backup and a second confirmation.',
      ];
      return {
        tables: progress,
        warnings,
        dependencyOrder: selected.map((x) => `${x.table.schema}.${x.table.table}`),
        estimatedBytes,
        estimatedSeconds: Math.ceil(estimatedBytes / request.options.bytesPerSecond),
        targetBytes: bytes,
        targetLimitBytes: request.targetLimitBytes,
        quotaFits: bytes + estimatedBytes <= request.targetLimitBytes,
      };
    } finally {
      await s.query('ROLLBACK').catch(() => undefined);
      await Promise.all([s.end(), t?.end()]);
    }
  }
  private async read(c: Client, id: string): Promise<Stored> {
    const r = await c.query(
      `SELECT request,report,prepared,cancelled FROM ${NS}.jobs WHERE id=$1`,
      [id],
    );
    if (!r.rowCount) throw AgentError.notFound('Transfer not found');
    return r.rows[0] as Stored;
  }
  private async save(c: Client, report: TransferReport) {
    report.elapsedMs = Date.now() - Date.parse(report.startedAt);
    await c.query(`UPDATE ${NS}.jobs SET report=$2::jsonb WHERE id=$1`, [
      report.id,
      JSON.stringify(report),
    ]);
  }
  async start(id: string, request: AgentTransferRequest) {
    if (request.sourceInstanceId === request.targetInstanceId)
      throw AgentError.badRequest('Source and target must differ');
    const c = await this.connect(request.sourceInstanceId);
    try {
      await this.journal(c);
      const report: TransferReport = {
        id,
        mode: request.mode,
        status: 'PREPARING',
        tables: [],
        warnings: [],
        startedAt: new Date().toISOString(),
        finishedAt: null,
        errorMessage: null,
        awaitingConfirmation: false,
        bytes: 0,
        elapsedMs: 0,
        timings: {},
      };
      await c.query(
        `INSERT INTO ${NS}.jobs(id,request,report) VALUES($1,$2::jsonb,$3::jsonb) ON CONFLICT DO NOTHING`,
        [id, JSON.stringify(request), JSON.stringify(report)],
      );
      const same = await c.query(`SELECT request=$2::jsonb AS same FROM ${NS}.jobs WHERE id=$1`, [
        id,
        JSON.stringify(request),
      ]);
      if (!same.rows[0].same)
        throw AgentError.conflict('Transfer id is already bound to different options');
      const row = await this.read(c, id);
      if (!terminal.has(row.report.status) && !row.report.awaitingConfirmation)
        this.launch(id, request, false);
      return row.report;
    } finally {
      await c.end();
    }
  }
  async status(source: string, id: string) {
    const c = await this.connect(source);
    try {
      await this.journal(c);
      const row = await this.read(c, id);
      if (
        row.report.awaitingConfirmation &&
        Date.now() - Date.parse(row.report.startedAt) >
          Math.min(this.maxDurationMs, row.request.maxDurationMs ?? this.maxDurationMs) &&
        !this.running.has(id)
      ) {
        row.report.status = 'FAILED';
        row.report.awaitingConfirmation = false;
        row.report.finishedAt = new Date().toISOString();
        row.report.errorMessage =
          'Transfer exceeded its maximum duration. Source rows were retained.';
        await this.save(c, row.report);
      }
      if (!terminal.has(row.report.status) && !row.report.awaitingConfirmation)
        this.launch(id, row.request, row.report.status === 'DELETING_SOURCE');
      if (terminal.has(row.report.status) && !this.running.has(id))
        await this.cleanup(c, id, row.request).catch(() => undefined);
      return row.report;
    } finally {
      await c.end();
    }
  }
  private async cleanup(source: Client, id: string, request: AgentTransferRequest) {
    // Terminal reports are sufficient for idempotent replies; row-key journals are no longer needed.
    await source.query(`DELETE FROM ${NS}.keys WHERE job=$1`, [id]);
    if (!request.targetInstanceId) return;
    const target = await this.connect(request.targetInstanceId);
    try {
      if ((await target.query('SELECT to_regclass($1) AS name', [NS + '.applied'])).rows[0].name)
        await target.query(`DELETE FROM ${NS}.applied WHERE job=$1;`, [id]);
      if ((await target.query('SELECT to_regclass($1) AS name', [NS + '.batches'])).rows[0].name)
        await target.query(`DELETE FROM ${NS}.batches WHERE job=$1`, [id]);
    } finally {
      await target.end();
    }
  }
  async confirm(source: string, id: string, backupId: string) {
    const c = await this.connect(source);
    try {
      const row = await this.read(c, id);
      if (row.report.status === 'COMPLETED') return row.report;
      if (
        row.request.mode !== 'MOVE' ||
        row.cancelled ||
        !row.report.awaitingConfirmation ||
        row.report.status !== 'VERIFYING'
      )
        throw AgentError.conflict('Transfer is not ready for source deletion');
      row.report.sourceBackupId = backupId;
      row.report.awaitingConfirmation = false;
      row.report.status = 'DELETING_SOURCE';
      await this.save(c, row.report);
      this.launch(id, row.request, true);
      return row.report;
    } finally {
      await c.end();
    }
  }
  async cancel(source: string, id: string, mode: TransferMode = 'COPY') {
    const c = await this.connect(source);
    let target: string | undefined;
    try {
      await this.journal(c);
      const tombstone: TransferReport = {
        id,
        mode,
        status: 'CANCELLED',
        tables: [],
        warnings: [],
        startedAt: new Date().toISOString(),
        finishedAt: new Date().toISOString(),
        errorMessage: null,
        awaitingConfirmation: false,
        bytes: 0,
        elapsedMs: 0,
      };
      await c.query(
        `INSERT INTO ${NS}.jobs(id,request,report,cancelled) VALUES($1,'{}'::jsonb,$2::jsonb,true) ON CONFLICT DO NOTHING`,
        [id, JSON.stringify(tombstone)],
      );
      const row = await this.read(c, id);
      if (terminal.has(row.report.status)) return row.report;
      const changed = await c.query(
        `UPDATE ${NS}.jobs SET cancelled=true WHERE id=$1 AND report->>'status' NOT IN ('COMPLETED','FAILED','CANCELLED') RETURNING id`,
        [id],
      );
      if (!changed.rowCount) return (await this.read(c, id)).report;
      target = row.request.targetInstanceId;
      this.running.get(id)?.abort();
      for (const instance of [source, target]) {
        const cancel = await this.connect(instance);
        try {
          await cancel.query(
            'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name=$1 AND pid<>pg_backend_pid()',
            ['spx-transfer-' + id],
          );
        } finally {
          await cancel.end();
        }
      }
      if (!this.running.has(id)) {
        row.report.status = 'CANCELLED';
        row.report.awaitingConfirmation = false;
        row.report.finishedAt = new Date().toISOString();
        await this.save(c, row.report);
        await this.cleanup(c, id, row.request).catch(() => undefined);
      }
      return row.report;
    } finally {
      await c.end();
    }
  }
  private launch(id: string, request: AgentTransferRequest, deleting: boolean) {
    if (this.running.has(id)) return;
    const abort = new AbortController();
    this.running.set(id, abort);
    void this.execute(id, request, abort, deleting)
      .finally(() => this.running.delete(id))
      .catch(() => undefined);
  }
  private async check(c: Client, id: string, startedAt: string, abort: AbortSignal) {
    if (abort.aborted) throw AgentError.conflict('Transfer cancelled');
    if (Date.now() - Date.parse(startedAt) > this.maxDurationMs)
      throw AgentError.conflict('Transfer exceeded its maximum duration');
    const r = await c.query(`SELECT cancelled FROM ${NS}.jobs WHERE id=$1`, [id]);
    if (r.rows[0]?.cancelled) throw AgentError.conflict('Transfer cancelled');
  }
  private async stream(
    source: Client,
    select: string,
    target: Client,
    copy: string,
    rate: number,
    signal: AbortSignal,
    onBytes?: (n: number) => void,
  ) {
    const throttle = transferThrottle(rate, onBytes);
    await pipeline(
      source.query(copyTo(`COPY (${select}) TO STDOUT`)),
      throttle,
      target.query(copyFrom(copy)),
      { signal },
    );
  }
  private async hash(c: Client, select: string, signal: AbortSignal) {
    const h = createHash('sha256');
    await pipeline(
      c.query(copyTo(`COPY (${select}) TO STDOUT`)),
      new Writable({
        write(chunk, _enc, done) {
          h.update(chunk);
          done();
        },
      }),
      { signal },
    );
    return h.digest('hex');
  }
  private condition(id: string, table: TransferCatalogTable, alias = 'k') {
    return `${alias}.job=${ql(id)}::uuid AND ${alias}.tab=${ql(keyOf(table))}`;
  }
  private async prepare(
    c: Client,
    control: Client,
    id: string,
    request: AgentTransferRequest,
    report: TransferReport,
    signal: AbortSignal,
  ): Promise<Selection[]> {
    const tables = await catalog(c),
      items = await selection(c, tables, request.tables, request.options);
    this.checkRows(request, items);
    await control.query('BEGIN');
    try {
      await control.query(`DELETE FROM ${NS}.keys WHERE job=$1`, [id]);
      report.tables = items.map(emptyTable);
      report.warnings = [...new Set(items.flatMap((i) => i.table.warnings))];
      for (const item of items) {
        await c.query(
          `UPDATE ${item.keys} k SET fingerprint=${rowHash('s')} FROM ${tableSql(item.table)} s WHERE ${joinKey(item.table, 's', 'k.pk')}`,
        );
        await control.query(
          'CREATE TEMP TABLE spx_key_stage(pk jsonb,fingerprint text,ordinal bigint) ON COMMIT DROP',
        );
        await this.stream(
          c,
          `SELECT pk,fingerprint,ordinal FROM ${item.keys}`,
          control,
          'COPY spx_key_stage(pk,fingerprint,ordinal) FROM STDIN',
          request.options.bytesPerSecond,
          signal,
        );
        await control.query(
          `INSERT INTO ${NS}.keys(job,tab,pk,fingerprint,ordinal) SELECT $1,$2,pk,fingerprint,ordinal FROM spx_key_stage`,
          [id, keyOf(item.table)],
        );
        await control.query('DROP TABLE spx_key_stage');
      }
      report.status = 'COPYING';
      await control.query(`UPDATE ${NS}.jobs SET prepared=true,report=$2::jsonb WHERE id=$1`, [
        id,
        JSON.stringify(report),
      ]);
      await control.query('COMMIT');
      return items;
    } catch (error) {
      await control.query('ROLLBACK');
      throw error;
    }
  }
  private async resume(
    c: Client,
    control: Client,
    id: string,
    report: TransferReport,
  ): Promise<Selection[]> {
    const tables = await catalog(c);
    const items = report.tables.map((p) => {
      const table = tables.find((t) => keyOf(t) === keyOf(p));
      if (!table) throw AgentError.conflict('Source schema changed after restart');
      return {
        table,
        input: {
          schema: p.schema,
          table: p.table,
          mode: p.mode,
          dateColumn: p.dateColumn,
          from: p.from,
          to: p.to,
        },
        keys: `${NS}.keys`,
        count: p.rowsPlanned,
      };
    });
    await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    if (items.length)
      await c.query(
        `LOCK TABLE ${items.map((i) => tableSql(i.table)).join(',')} IN ACCESS SHARE MODE`,
      );
    for (const item of items) {
      const count = await c.query(
        `SELECT count(*)::text AS n FROM ${NS}.keys k LEFT JOIN ${tableSql(item.table)} s ON ${joinKey(item.table, 's', 'k.pk')} WHERE ${this.condition(id, item.table)} AND (s IS NULL OR ${rowHash('s')}<>k.fingerprint)`,
      );
      if (Number(count.rows[0].n))
        throw AgentError.conflict(
          'Snapshot invalidated after restart: selected source rows changed. Copied target rows are retained.',
        );
    }
    await this.check(control, id, report.startedAt, new AbortController().signal);
    return items;
  }
  private keyWhere(item: Selection, id: string, alias = 'k') {
    return item.keys === `${NS}.keys` ? this.condition(id, item.table, alias) : 'true';
  }
  private async batch(
    source: Client,
    target: Client,
    id: string,
    item: Selection,
    low: number,
    high: number,
    request: AgentTransferRequest,
    signal: AbortSignal,
  ) {
    const table = item.table,
      columns = table.columns.filter((c) => !c.generated).map((c) => c.name),
      names = columns.map(qi).join(','),
      key = this.condition(id, table, 'a');
    const already = await target.query(
      `SELECT count(*)::text AS n FROM ${NS}.applied a WHERE ${key} AND a.ordinal>$1 AND a.ordinal<=$2`,
      [low, high],
    );
    const expected = await source.query(
      `SELECT count(*)::text AS n FROM ${item.keys} k WHERE ${this.keyWhere(item, id)} AND k.ordinal>$1 AND k.ordinal<=$2`,
      [low, high],
    );
    if (Number(already.rows[0].n) === Number(expected.rows[0].n)) return;
    const size = Number(
      (await target.query('SELECT pg_database_size(current_database())::text AS n')).rows[0].n,
    );
    if (size >= request.targetLimitBytes)
      throw AgentError.conflict('Target storage quota reached. Increase target storage and retry.');
    await target.query('BEGIN');
    let bytes = 0;
    try {
      await target.query("SET LOCAL session_replication_role='replica'");
      await target.query(
        `CREATE TEMP TABLE spx_transfer_stage (LIKE ${tableSql(table)} INCLUDING GENERATED) ON COMMIT DROP; CREATE TEMP TABLE spx_transfer_meta(pk jsonb,fingerprint text,ordinal bigint) ON COMMIT DROP`,
      );
      const where = `${this.keyWhere(item, id)} AND k.ordinal>${low} AND k.ordinal<=${high}`;
      await this.stream(
        source,
        `SELECT ${columns.map((c) => 's.' + qi(c)).join(',')} FROM ${item.keys} k CROSS JOIN LATERAL(SELECT * FROM ${tableSql(table)} s WHERE ${joinKey(table, 's', 'k.pk')} LIMIT 1) s WHERE ${where} ORDER BY k.ordinal`,
        target,
        `COPY spx_transfer_stage(${names}) FROM STDIN`,
        request.options.bytesPerSecond,
        signal,
        (n) => {
          bytes += n;
        },
      );
      await this.stream(
        source,
        `SELECT k.pk,k.fingerprint,k.ordinal FROM ${item.keys} k WHERE ${where} ORDER BY k.ordinal`,
        target,
        'COPY spx_transfer_meta(pk,fingerprint,ordinal) FROM STDIN',
        request.options.bytesPerSecond,
        signal,
      );
      // COPY creates fresh temporary tables; statistics prevent a growing-target scan per batch.
      await target.query('ANALYZE spx_transfer_stage; ANALYZE spx_transfer_meta');
      const todo = `SELECT ${columns.map((c) => 's.' + qi(c)).join(',')} FROM spx_transfer_stage s JOIN spx_transfer_meta m ON ${rowKey(table, 's')}=m.pk LEFT JOIN LATERAL (SELECT true AS present FROM ${NS}.applied a WHERE ${key} AND a.pk=m.pk LIMIT 1) prior ON true WHERE prior.present IS NULL`;
      if (request.options.conflict === 'FAIL') {
        const conflicts = await target.query(
          `SELECT 1 FROM (${todo}) b CROSS JOIN LATERAL (SELECT 1 FROM ${tableSql(table)} t WHERE ${table.primaryKey.map((c) => `t.${qi(c)}=b.${qi(c)}`).join(' AND ')} LIMIT 1) hit LIMIT 1`,
        );
        if (conflicts.rowCount)
          throw AgentError.conflict('Target already has a selected primary key (FAIL strategy).');
      }
      const writable = columns.filter((c) => !table.primaryKey.includes(c));
      const conflict =
        request.options.conflict === 'UPSERT' && writable.length
          ? `DO UPDATE SET ${writable.map((c) => `${qi(c)}=EXCLUDED.${qi(c)}`).join(',')}`
          : 'DO NOTHING';
      await target.query(
        `WITH written AS(INSERT INTO ${tableSql(table)}(${names}) OVERRIDING SYSTEM VALUE ${todo} ON CONFLICT(${table.primaryKey.map(qi).join(',')}) ${conflict} RETURNING *) INSERT INTO ${NS}.applied(job,tab,pk,fingerprint,ordinal,copied) SELECT $1,$2,m.pk,m.fingerprint,m.ordinal,EXISTS(SELECT 1 FROM written w WHERE ${rowKey(table, 'w')}=m.pk) FROM spx_transfer_meta m ON CONFLICT DO NOTHING`,
        [id, keyOf(table)],
      );
      await target.query(
        `INSERT INTO ${NS}.batches(job,tab,checkpoint,bytes) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
        [id, keyOf(table), high, bytes],
      );
      if (signal.aborted) throw AgentError.conflict('Transfer cancelled');
      await target.query('COMMIT');
    } catch (error) {
      await target.query('ROLLBACK').catch(() => undefined);
      throw error;
    }
  }
  private async stats(
    target: Client,
    id: string,
    p: TransferTableProgress,
    low: number,
    high: number,
  ) {
    const r = await target.query(
      `SELECT count(*) FILTER(WHERE copied)::text AS copied,count(*) FILTER(WHERE NOT copied)::text AS skipped FROM ${NS}.applied a WHERE a.job=$1 AND a.tab=$2 AND a.ordinal>$3 AND a.ordinal<=$4`,
      [id, keyOf(p), low, high],
    );
    p.rowsCopied += Number(r.rows[0].copied);
    p.rowsSkipped += Number(r.rows[0].skipped);
    p.bytes += Number(
      (
        await target.query(
          `SELECT coalesce(sum(bytes),0)::text AS n FROM ${NS}.batches WHERE job=$1 AND tab=$2 AND checkpoint>$3 AND checkpoint<=$4`,
          [id, keyOf(p), low, high],
        )
      ).rows[0].n,
    );
  }
  private async verify(
    source: Client,
    target: Client,
    id: string,
    items: Selection[],
    report: TransferReport,
    signal: AbortSignal,
  ) {
    for (const item of items) {
      const t = item.table,
        p = report.tables.find((p) => keyOf(p) === keyOf(t))!;
      const where = this.condition(id, t);
      p.sourceKeyChecksum = await this.hash(
        source,
        `SELECT k.pk FROM ${NS}.keys k WHERE ${where} ORDER BY k.pk`,
        signal,
      );
      p.sourceChecksum = await this.hash(
        source,
        `SELECT k.pk,k.fingerprint FROM ${NS}.keys k WHERE ${where} ORDER BY k.pk`,
        signal,
      );
      const targetWhere = this.condition(id, t, 'a');
      p.targetKeyChecksum = await this.hash(
        target,
        `SELECT a.pk FROM ${NS}.applied a JOIN ${tableSql(t)} s ON ${joinKey(t, 's', 'a.pk')} WHERE ${targetWhere} ORDER BY a.pk`,
        signal,
      );
      p.targetChecksum = await this.hash(
        target,
        `SELECT a.pk,${rowHash('s')} FROM ${NS}.applied a JOIN ${tableSql(t)} s ON ${joinKey(t, 's', 'a.pk')} WHERE ${targetWhere} ORDER BY a.pk`,
        signal,
      );
      const counts = await target.query(
        `SELECT count(*) FILTER(WHERE s.${qi(t.primaryKey[0]!)} IS NOT NULL AND ${rowHash('s')}=a.fingerprint)::text AS verified,count(*) FILTER(WHERE (s IS NULL OR ${rowHash('s')}<>a.fingerprint) AND a.copied)::text AS tampered FROM ${NS}.applied a LEFT JOIN ${tableSql(t)} s ON ${joinKey(t, 's', 'a.pk')} WHERE ${targetWhere}`,
      );
      p.rowsVerified = Number(counts.rows[0].verified);
      const exact =
        p.rowsVerified === p.rowsPlanned &&
        p.sourceChecksum === p.targetChecksum &&
        p.sourceKeyChecksum === p.targetKeyChecksum;
      if (
        Number(counts.rows[0].tampered) ||
        (!exact &&
          (report.mode === 'MOVE' ||
            report.tables.length === 0 ||
            p.rowsVerified + p.rowsSkipped < p.rowsPlanned ||
            (report.mode === 'COPY' && p.rowsSkipped === 0)))
      )
        throw AgentError.conflict(
          'Verification failed: target row counts or content checksums differ. Source deletion is blocked.',
        );
      p.status = exact ? 'VERIFIED' : 'VERIFIED_WITH_SKIPS';
      if (!exact)
        report.warnings.push(
          'Existing conflicting target rows were skipped; their source rows are retained.',
        );
    }
  }
  private async validateForeignKeys(target: Client, id: string, items: Selection[]) {
    for (const { table: t } of items)
      for (const f of t.foreignKeys) {
        const parent = { schema: f.parentSchema, table: f.parentTable };
        const relation = f.columns
          .map((col, i) => `c.${qi(col)}=p.${qi(f.parentColumns[i]!)}`)
          .join(' AND ');
        const rows = await target.query(
          `SELECT 1 FROM ${tableSql(t)} c JOIN ${NS}.applied a ON ${joinKey(t, 'c', 'a.pk')} WHERE ${this.condition(id, t, 'a')} AND ${f.columns.map((col) => `c.${qi(col)} IS NOT NULL`).join(' AND ')} AND NOT EXISTS(SELECT 1 FROM ${tableSql(parent)} p WHERE ${relation}) LIMIT 1`,
        );
        if (rows.rowCount)
          throw AgentError.conflict(
            'Transferred foreign-key rows have a missing target parent. Source deletion is blocked.',
          );
      }
  }
  private async sequences(target: Client, items: Selection[]) {
    for (const { table: t } of items)
      for (const col of t.columns) {
        if (!col.identity && !col.expression?.startsWith('nextval(')) continue;
        const r = await target.query('SELECT pg_get_serial_sequence($1,$2) AS sequence', [
          tableSql(t),
          col.name,
        ]);
        const sequence = r.rows[0].sequence as string | null;
        if (!sequence) continue;
        await target.query('BEGIN');
        try {
          await target.query(`LOCK TABLE ${tableSql(t)} IN SHARE ROW EXCLUSIVE MODE`);
          await target.query(
            `SELECT setval($1::regclass,GREATEST(COALESCE((SELECT max(${qi(col.name)}) FROM ${tableSql(t)}),1),pg_sequence_last_value($1::regclass)),true)`,
            [sequence],
          );
          await target.query('COMMIT');
        } catch (error) {
          await target.query('ROLLBACK');
          throw error;
        }
      }
  }
  private async removeSource(
    source: Client,
    target: Client,
    control: Client,
    id: string,
    request: AgentTransferRequest,
    report: TransferReport,
    signal: AbortSignal,
  ) {
    if (report.mode !== 'MOVE' || !report.sourceBackupId)
      throw AgentError.conflict('A completed source backup and second confirmation are required.');
    const setting = await source.query(
      "SELECT current_setting('default_transaction_read_only') AS value",
    );
    // The connector's maintenance override is intentional; inspect the stored database default too.
    const dbSetting = await source.query(
      "SELECT 1 FROM pg_db_role_setting WHERE setdatabase=(SELECT oid FROM pg_database WHERE datname=current_database()) AND setrole=0 AND 'default_transaction_read_only=on'=ANY(setconfig)",
    );
    const guard = (
      await source.query("SELECT to_regclass('spernix_quota.state') IS NOT NULL AS present")
    ).rows[0].present;
    const hardened =
      guard &&
      Boolean((await source.query('SELECT 1 FROM spernix_quota.state WHERE id=true')).rowCount);
    if ((setting.rows[0].value === 'on' || dbSetting.rowCount) && !hardened)
      throw AgentError.conflict(
        'Increase source quota before MOVE cleanup: the database read-only default also blocks deletes.',
      );
    const tables = await catalog(source),
      targetTables = await catalog(target);
    const items: Selection[] = report.tables.map((p) => {
      const t = tables.find((t) => keyOf(t) === keyOf(p));
      if (!t) throw AgentError.conflict('Source schema changed');
      return { table: t, input: p, keys: `${NS}.keys`, count: p.rowsPlanned };
    });
    await compatible(
      items.map((i) => i.table),
      targetTables,
    );
    await source.query('BEGIN');
    await target.query('BEGIN');
    try {
      if (tables.length)
        await source.query(
          `LOCK TABLE ${tables.map(tableSql).join(',')} IN SHARE ROW EXCLUSIVE MODE`,
        );
      if (targetTables.length)
        await target.query(
          `LOCK TABLE ${targetTables.map(tableSql).join(',')} IN SHARE ROW EXCLUSIVE MODE`,
        );
      if (
        JSON.stringify(
          (await catalog(source)).map((t) => [
            keyOf(t),
            t.columns,
            t.primaryKey,
            t.foreignKeys,
            t.unsupported,
          ]),
        ) !==
        JSON.stringify(
          tables.map((t) => [keyOf(t), t.columns, t.primaryKey, t.foreignKeys, t.unsupported]),
        )
      )
        throw AgentError.conflict('Source schema changed before deletion; retry the transfer');
      await this.check(control, id, report.startedAt, signal);
      for (const item of items) {
        const changed = await source.query(
          `SELECT 1 FROM ${NS}.keys k LEFT JOIN ${tableSql(item.table)} s ON ${joinKey(item.table, 's', 'k.pk')} WHERE ${this.condition(id, item.table)} AND (s IS NULL OR ${rowHash('s')}<>k.fingerprint) LIMIT 1`,
        );
        if (changed.rowCount)
          throw AgentError.conflict(
            'Selected source rows changed after the snapshot. Source deletion is blocked.',
          );
      }
      await this.verify(source, target, id, items, report, signal);
      await this.validateForeignKeys(target, id, items);
      const included = new Map(items.map((i) => [keyOf(i.table), i]));
      for (const child of tables)
        for (const fk of child.foreignKeys) {
          const parent = included.get(keyOf({ schema: fk.parentSchema, table: fk.parentTable }));
          if (!parent) continue;
          const selected = included.get(keyOf(child));
          const relation = fk.columns
            .map((col, i) => `c.${qi(col)}=p.${qi(fk.parentColumns[i]!)}`)
            .join(' AND ');
          const outside = await source.query(
            `SELECT 1 FROM ${tableSql(child)} c JOIN ${tableSql(parent.table)} p ON ${relation} JOIN ${NS}.keys k ON ${joinKey(parent.table, 'p', 'k.pk')} WHERE ${this.condition(id, parent.table)} AND ${selected ? `NOT EXISTS(SELECT 1 FROM ${NS}.keys ck WHERE ${this.condition(id, child, 'ck')} AND ${joinKey(child, 'c', 'ck.pk')})` : 'true'} LIMIT 1`,
          );
          if (outside.rowCount)
            throw AgentError.conflict(
              'A skipped or concurrently inserted child refers to a selected parent. Source deletion is blocked.',
            );
        }
      await source.query("SET LOCAL session_replication_role='replica'");
      for (const item of [...items].reverse()) {
        let checkpoint = 0,
          deleted = 0;
        const t = item.table;
        while (true) {
          await this.check(control, id, report.startedAt, signal);
          const next = await source.query(
            `SELECT max(ordinal)::text AS high FROM(SELECT ordinal FROM ${NS}.keys k WHERE ${this.condition(id, t)} AND ordinal>$1 ORDER BY ordinal LIMIT $2) q`,
            [checkpoint, request.options.batchRows],
          );
          if (next.rows[0].high === null) break;
          const high = Number(next.rows[0].high);
          const r = await source.query(
            `DELETE FROM ${tableSql(t)} s USING ${NS}.keys k WHERE ${this.condition(id, t)} AND k.ordinal>$1 AND k.ordinal<=$2 AND ${joinKey(t, 's', 'k.pk')} AND ${rowHash('s')}=k.fingerprint`,
            [checkpoint, high],
          );
          deleted += r.rowCount ?? 0;
          checkpoint = high;
        }
        if (deleted !== item.count)
          throw AgentError.conflict(
            'Source deletion count changed; deletion transaction rolled back.',
          );
        report.tables.find((p) => keyOf(p) === keyOf(t))!.rowsDeleted = deleted;
      }
      await this.check(control, id, report.startedAt, signal);
      report.status = 'COMPLETED';
      report.finishedAt = new Date().toISOString();
      report.awaitingConfirmation = false;
      // Persist completion atomically with the source deletes: a restart can distinguish a committed deletion.
      const completion = await source.query(
        `UPDATE ${NS}.jobs SET report=$2::jsonb WHERE id=$1 AND NOT cancelled RETURNING id`,
        [id, JSON.stringify(report)],
      );
      if (!completion.rowCount) throw AgentError.conflict('Transfer cancelled');
      await source.query('COMMIT');
      await target.query('COMMIT');
    } catch (error) {
      await Promise.all([
        source.query('ROLLBACK').catch(() => undefined),
        target.query('ROLLBACK').catch(() => undefined),
      ]);
      for (const p of report.tables) p.rowsDeleted = 0;
      throw error;
    }
  }
  private async execute(
    id: string,
    request: AgentTransferRequest,
    abort: AbortController,
    deleting: boolean,
  ) {
    const control = await this.connect(request.sourceInstanceId);
    let source: Client | undefined,
      target: Client | undefined,
      report: TransferReport | undefined,
      timer: NodeJS.Timeout | undefined;
    const stopQueries = () => {
      void source?.end().catch(() => undefined);
      void target?.end().catch(() => undefined);
    };
    abort.signal.addEventListener('abort', stopQueries, { once: true });
    try {
      const stored = await this.read(control, id);
      report = stored.report;
      if (terminal.has(report.status)) return;
      source = await this.connect(request.sourceInstanceId, 'spx-transfer-' + id);
      target = await this.connect(request.targetInstanceId, 'spx-transfer-' + id);
      const remaining = Math.max(
        1,
        Math.min(this.maxDurationMs, request.maxDurationMs ?? this.maxDurationMs) -
          (Date.now() - Date.parse(report.startedAt)),
      );
      timer = setTimeout(() => {
        abort.abort();
        for (const instance of [request.sourceInstanceId, request.targetInstanceId])
          void this.connect(instance)
            .then(async (c) => {
              try {
                await c.query(
                  'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name=$1',
                  ['spx-transfer-' + id],
                );
              } finally {
                await c.end();
              }
            })
            .catch(() => undefined);
      }, remaining);
      timer.unref();
      const sourceLock = await source.query(
          "SELECT pg_try_advisory_lock(hashtextextended('spernix-transfer:'||current_database(),0)) AS locked",
        ),
        targetLock = await target.query(
          "SELECT pg_try_advisory_lock(hashtextextended('spernix-transfer:'||current_database(),0)) AS locked",
        );
      if (!sourceLock.rows[0].locked || !targetLock.rows[0].locked) return;
      await this.journal(target);
      await this.check(control, id, report.startedAt, abort.signal);
      if (deleting) {
        const start = Date.now();
        await this.removeSource(source, target, control, id, request, report, abort.signal);
        report.timings = { ...report.timings, deletingMs: Date.now() - start };
        await this.save(control, report);
        return;
      }
      const prepStart = Date.now();
      if (request.cloneSchema && !(await catalog(target)).length)
        await this.clone(request.sourceInstanceId, request.targetInstanceId, id, abort.signal);
      const items = stored.prepared
        ? await this.resume(source, control, id, report)
        : await this.prepare(source, control, id, request, report, abort.signal);
      await compatible(
        items.map((i) => i.table),
        await catalog(target),
      );
      report.timings = {
        ...report.timings,
        preparingMs: (report.timings?.preparingMs ?? 0) + Date.now() - prepStart,
      };
      report.status = 'COPYING';
      await this.save(control, report);
      const copying = Date.now();
      for (const item of items) {
        const p = report.tables.find((p) => keyOf(p) === keyOf(item.table))!;
        p.status = 'COPYING';
        let checkpoint = p.checkpoint;
        while (true) {
          await this.check(control, id, report.startedAt, abort.signal);
          const next = await control.query(
            `SELECT max(ordinal)::text AS high FROM(SELECT ordinal FROM ${NS}.keys k WHERE ${this.condition(id, item.table)} AND ordinal>$1 ORDER BY ordinal LIMIT $2) q`,
            [checkpoint, request.options.batchRows],
          );
          if (next.rows[0].high === null) break;
          const high = Number(next.rows[0].high);
          await this.batch(source, target, id, item, checkpoint, high, request, abort.signal);
          await this.stats(target, id, p, checkpoint, high);
          checkpoint = high;
          p.checkpoint = high;
          report.bytes = report.tables.reduce((n, t) => n + t.bytes, 0);
          await this.save(control, report);
        }
        p.status = 'COPIED';
      }
      report.timings = {
        ...report.timings,
        copyingMs: (report.timings?.copyingMs ?? 0) + Date.now() - copying,
      };
      await source.query('ROLLBACK');
      report.status = 'VERIFYING';
      await this.save(control, report);
      const verifying = Date.now();
      await this.verify(control, target, id, items, report, abort.signal);
      await this.validateForeignKeys(target, id, items);
      await this.sequences(target, items);
      report.timings = { ...report.timings, verifyingMs: Date.now() - verifying };
      await this.check(control, id, report.startedAt, abort.signal);
      if (request.mode === 'MOVE') {
        report.awaitingConfirmation = true;
        report.status = 'VERIFYING';
      } else {
        report.status = 'COMPLETED';
        report.finishedAt = new Date().toISOString();
      }
      await this.save(control, report);
    } catch (error) {
      await Promise.all([
        source?.query('ROLLBACK').catch(() => undefined),
        target?.query('ROLLBACK').catch(() => undefined),
      ]);
      if (report) {
        const durable = await this.read(control, id).catch(() => null);
        if (durable?.report.status === 'COMPLETED') return;
        report.status = durable?.cancelled ? 'CANCELLED' : 'FAILED';
        report.awaitingConfirmation = false;
        report.finishedAt = new Date().toISOString();
        report.errorMessage = durable?.cancelled
          ? 'Transfer cancelled. Committed target rows are retained.'
          : safeError(error);
        for (const p of report.tables) p.rowsDeleted = 0;
        await this.save(control, report).catch(() => undefined);
      }
    } finally {
      clearTimeout(timer);
      abort.signal.removeEventListener('abort', stopQueries);
      if (report && terminal.has(report.status))
        await this.cleanup(control, id, request).catch(() => undefined);
      await Promise.all([
        source?.end().catch(() => undefined),
        target?.end().catch(() => undefined),
        control.end().catch(() => undefined),
      ]);
    }
  }
}
