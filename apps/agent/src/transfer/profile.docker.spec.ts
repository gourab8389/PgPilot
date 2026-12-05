import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { performance } from 'node:perf_hooks';
import { Test } from '@nestjs/testing';
import { Client } from 'pg';
import type { AgentInstanceSpec, EditorSession, TransferReport } from '@pg-pilot/types';
import { AgentConfigModule } from '../config/config.module';
import { validateEnv } from '../config/env';
import { InstancesModule } from '../instances/instances.module';
import { InstancesService } from '../instances/instances.service';
import { ADMIN_ROLE } from '../instances/tenant';
import { QueryModule } from '../query/query.module';
import { QueryService } from '../query/query.service';
import { importRows } from '../tables/import';
import { page } from '../tables/rows';
import { TransferEngine } from './engine';
import { seedProfileTables } from './profile-fixtures';
import { observeClient, type Profile } from './profile-observer';
const suite =
  process.env.RUN_DOCKER_TESTS === '1' && process.env.RUN_PERFORMANCE_PROFILE === '1'
    ? describe
    : describe.skip;
suite.each(['SHARED_DATABASE', 'DEDICATED_CONTAINER'] as const)(
  'performance profile 2 (%s)',
  (kind) => {
    it('profiles a full GiB transfer, 500000-row import and million-row first page', async () => {
      const env = validateEnv({
        ...parseEnv(readFileSync('.env', 'utf8')),
        ...process.env,
        NODE_ENV: 'test',
      });
      const module = await Test.createTestingModule({
        imports: [AgentConfigModule.forRoot(env), InstancesModule, QueryModule],
      }).compile();
      const instances = module.get(InstancesService),
        query = module.get(QueryService),
        owned: string[] = [];
      const specs = new Map<string, AgentInstanceSpec>();
      const create = async () => {
        const id = randomUUID(),
          suffix = randomBytes(5).toString('hex');
        const spec: AgentInstanceSpec = {
          kind,
          postgresVersion: '17',
          databaseName: 'spx_profile_' + suffix,
          roleName: 'spx_profile_' + suffix,
          password: randomBytes(24).toString('base64url'),
          cpuLimit: 1,
          memoryLimitMb: 512,
          maxConnections: 20,
        };
        owned.push(id);
        specs.set(id, spec);
        await instances.ensure(id, spec);
        return id;
      };
      const timing: Profile = {},
        plan: { nodes?: unknown[] } = {};
      let trace = false;
      const connect = async (id: string, name = 'spx-profile') => {
        const b = await instances.backendOf(id);
        const c = new Client({
          host: '127.0.0.1',
          port: b.port,
          database: b.databaseName,
          user: ADMIN_ROLE,
          password: b.adminPassword,
          application_name: name,
          connectionTimeoutMillis: 10000,
          statement_timeout: 600000,
          options: '-c default_transaction_read_only=off -c timezone=UTC',
        });
        c.on('error', () => undefined);
        await c.connect();
        if (trace) observeClient(c, timing, plan);
        return c;
      };
      const sql = async (id: string, text: string) => {
        const c = await connect(id);
        try {
          return await c.query(text);
        } finally {
          await c.end();
        }
      };
      const seed = async (id: string, text: string) => {
        const c = await connect(id);
        try {
          await seedProfileTables(c, specs.get(id)!.roleName, text);
        } finally {
          await c.end();
        }
      };
      const session = (id: string, mode: 'read' | 'write' = 'write'): EditorSession => {
        const s = specs.get(id)!;
        return {
          database: s.databaseName,
          role: s.roleName,
          password: s.password,
          queryId: randomUUID(),
          mode,
          timeoutMs: 60000,
          maxRows: 10000,
          maxBytes: 5 * 1024 ** 2,
        };
      };
      const measure = async <T>(work: () => Promise<T>) => {
        const start = performance.now();
        const value = await work();
        return { ms: Math.round(performance.now() - start), value };
      };
      try {
        const source = await create(),
          target = await create();
        for (const id of [source, target])
          await seed(
            id,
            'CREATE TABLE events(id integer PRIMARY KEY,at timestamptz,payload text);ALTER TABLE events ALTER COLUMN payload SET STORAGE EXTERNAL',
          );
        await seed(
          source,
          "INSERT INTO events SELECT g,'2026-01-01'::timestamptz,repeat(md5(g::text),128) FROM generate_series(1,262144) g;ANALYZE events",
        );
        const sourceBytes = Number(
          (await sql(source, "SELECT pg_total_relation_size('events')::text AS n")).rows[0].n,
        );
        expect(sourceBytes).toBeGreaterThanOrEqual(1024 ** 3);
        const walBefore = (
          await sql(
            target,
            'SELECT wal_bytes::text,wal_records::text,wal_fpi::text FROM pg_stat_wal',
          )
        ).rows[0];
        const engine = new TransferEngine(connect, async () => {
          throw new Error('Clone is not used in this fixture');
        });
        trace = true;
        const job = randomUUID(),
          started = performance.now(),
          cpu = process.cpuUsage();
        await engine.start(job, {
          sourceInstanceId: source,
          targetInstanceId: target,
          mode: 'COPY',
          tables: [{ schema: 'public', table: 'events', mode: 'ALL' }],
          options: {
            conflict: 'FAIL',
            foreignKeys: 'AUTO',
            batchRows: 1000,
            bytesPerSecond: 16 * 1024 ** 2,
          },
          targetLimitBytes: 8 * 1024 ** 3,
          cloneSchema: false,
        });
        let report: TransferReport;
        for (;;) {
          report = await engine.status(source, job);
          if (['COMPLETED', 'FAILED', 'CANCELLED'].includes(report.status)) break;
          if (performance.now() - started > 1200000) throw new Error('Profile transfer deadline');
          await new Promise((resolve) => setTimeout(resolve, 500));
        }
        const transferMs = Math.round(performance.now() - started),
          transferCPU = process.cpuUsage(cpu);
        trace = false;
        expect(report.status).toBe('COMPLETED');
        expect(report.tables[0]?.rowsVerified).toBe(262144);
        expect(report.tables[0]?.sourceChecksum).toBe(report.tables[0]?.targetChecksum);
        writeFileSync(
          join(
            tmpdir(),
            `spernix-profile-2-transfer-${process.env.PROFILE_PHASE ?? 'before'}-${kind}.json`,
          ),
          JSON.stringify(
            {
              tier: kind,
              transferMs,
              wireBytes: report.bytes,
              phases: report.timings,
              timing,
              mergePlan: plan.nodes,
            },
            null,
            2,
          ),
          'utf8',
        );

        const walAfter = (
          await sql(
            target,
            'SELECT wal_bytes::text,wal_records::text,wal_fpi::text FROM pg_stat_wal',
          )
        ).rows[0];
        const indexesBytes = Number(
          (await sql(target, "SELECT pg_indexes_size('events')::text AS n")).rows[0].n,
        );
        await seed(
          source,
          "CREATE TABLE million_rows(id integer PRIMARY KEY,label text);INSERT INTO million_rows SELECT i,'item-'||i FROM generate_series(1,1000000) i;ANALYZE million_rows;CREATE TABLE large_import(id integer PRIMARY KEY,v text)",
        );
        const firstTiming: Profile = {},
          importTiming: Profile = {};
        const first = await measure(() =>
          query.structured(source, session(source, 'read'), async (ctx) => {
            observeClient(ctx.client, firstTiming, {});
            return page(ctx, { schema: 'public', table: 'million_rows', limit: 100 });
          }),
        );
        expect(first.value.rows).toHaveLength(100);
        const payload = 'x'.repeat(48);
        let bytes = 5;
        for (let i = 1; i <= 500000; i++) bytes += String(i).length + 50;
        async function* data() {
          yield Buffer.from('id,v\n');
          for (let row = 1; row <= 500000;) {
            let block = '';
            for (let n = 0; n < 1000 && row <= 500000; n++, row++) block += `${row},${payload}\n`;
            yield Buffer.from(block);
          }
        }
        global.gc?.();
        const baseline = process.memoryUsage().rss,
          rss: number[] = [];
        const sampler = setInterval(() => rss.push(process.memoryUsage().rss), 100);
        const importCPUStart = process.cpuUsage();
        let imported: Awaited<ReturnType<typeof importRows>>, importMs: number;
        try {
          const r = await measure(() =>
            query.structured(source, session(source), async (ctx) => {
              observeClient(ctx.client, importTiming, {});
              return importRows(
                ctx,
                {
                  schema: 'public',
                  table: 'large_import',
                  format: 'csv',
                  mapping: { id: 'id', v: 'v' },
                  conflict: 'insert',
                  bytes,
                },
                data(),
                false,
              );
            }),
          );
          imported = r.value;
          importMs = r.ms;
        } finally {
          clearInterval(sampler);
          rss.push(process.memoryUsage().rss);
        }
        const importCPU = process.cpuUsage(importCPUStart);
        expect(imported.applied).toBe(500000);
        const rounded = (p: Profile) =>
          Object.fromEntries(
            Object.entries(p).map(([k, v]) => [k, { calls: v.calls, ms: Math.round(v.ms) }]),
          );
        const output = {
          phase: process.env.PROFILE_PHASE ?? 'before',
          tier: kind,
          sourceBytes,
          transfer: {
            rows: 262144,
            wireBytes: report.bytes,
            wallMs: transferMs,
            copyingMs: report.timings?.copyingMs,
            MiBPerSecond:
              Math.round(
                (report.bytes / 1024 ** 2 / ((report.timings?.copyingMs ?? transferMs) / 1000)) *
                  100,
              ) / 100,
            phases: report.timings,
            sql: rounded(timing),
            cpu: transferCPU,
            walDelta: Object.fromEntries(
              Object.keys(walBefore).map((k) => [k, Number(walAfter[k]) - Number(walBefore[k])]),
            ),
            indexesBytes,
            mergePlan: plan.nodes,
          },
          firstPage: { ms: first.ms, sql: rounded(firstTiming) },
          import: {
            rows: 500000,
            bytes,
            ms: importMs,
            MiBPerSecond: Math.round((bytes / 1024 ** 2 / (importMs / 1000)) * 100) / 100,
            sql: rounded(importTiming),
            cpu: importCPU,
            rssBaselineMiB: Math.round((baseline / 1024 ** 2) * 100) / 100,
            rssPeakMiB: Math.round((Math.max(baseline, ...rss) / 1024 ** 2) * 100) / 100,
            rssSamplesMiB: rss.map((n) => Math.round((n / 1024 ** 2) * 100) / 100),
          },
        };
        writeFileSync(
          join(tmpdir(), `spernix-profile-2-${output.phase}-${kind}.json`),
          JSON.stringify(output, null, 2),
          'utf8',
        );
        console.log(
          'Profile 2 totals',
          JSON.stringify({
            phase: output.phase,
            tier: kind,
            transferMiBPerSecond: output.transfer.MiBPerSecond,
            transferMs,
            importMiBPerSecond: output.import.MiBPerSecond,
            importMs,
            firstPageMs: first.ms,
          }),
        );
      } finally {
        for (const id of owned) await instances.remove(id).catch(() => undefined);
        await module.close();
      }
    }, 1500000);
  },
);
