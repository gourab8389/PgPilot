import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { BackupService } from '../backup/backup.service';
import { StorageService } from '../backup/storage.service';
import { parseEnv } from 'node:util';
import { Test } from '@nestjs/testing';
import { Client } from 'pg';
import {
  TRANSFER,
  type AgentInstanceSpec,
  type AgentTransferRequest,
  type TransferReport,
} from '@pg-pilot/types';
import { AgentConfigModule } from '../config/config.module';
import { validateEnv } from '../config/env';
import { InstancesService } from '../instances/instances.service';
import { ADMIN_ROLE } from '../instances/tenant';
import { TransferModule } from './transfer.module';
import { TransferAgentService } from './transfer.service';
jest.setTimeout(180000);
const suite = process.env.RUN_DOCKER_TESTS === '1' ? describe : describe.skip;
suite('streamed data transfer against real databases', () => {
  let service: TransferAgentService,
    instances: InstancesService,
    backup: BackupService,
    storage: StorageService;
  const owned: string[] = [];
  const defaults = {
    conflict: 'FAIL' as const,
    foreignKeys: 'AUTO' as const,
    batchRows: 2,
    bytesPerSecond: TRANSFER.bytesPerSecond,
  };
  const create = async () => {
    const id = randomUUID(),
      suffix = randomBytes(5).toString('hex');
    const spec: AgentInstanceSpec = {
      kind: 'SHARED_DATABASE',
      postgresVersion: '17',
      databaseName: 'spx_xfer_' + suffix,
      roleName: 'spx_xfer_r_' + suffix,
      password: randomBytes(24).toString('base64url'),
      cpuLimit: 0.5,
      memoryLimitMb: 512,
      maxConnections: 20,
    };
    owned.push(id);
    await instances.ensure(id, spec);
    return id;
  };
  const connect = async (id: string) => {
    const b = await instances.backendOf(id),
      c = new Client({
        host: '127.0.0.1',
        port: b.port,
        database: b.databaseName,
        user: ADMIN_ROLE,
        password: b.adminPassword,
        options: '-c timezone=UTC -c default_transaction_read_only=off',
      });
    c.on('error', () => undefined);
    await c.connect();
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
  const wait = async (source: string, id: string, awaiting = false) => {
    for (let i = 0; i < 3600; i++) {
      const r = await service.engine.status(source, id);
      if (
        ['COMPLETED', 'FAILED', 'CANCELLED'].includes(r.status) ||
        (awaiting && r.awaitingConfirmation)
      )
        return r;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error('Transfer timed out');
  };
  const req = (
    source: string,
    target: string,
    extra: Partial<AgentTransferRequest> = {},
  ): AgentTransferRequest => ({
    sourceInstanceId: source,
    targetInstanceId: target,
    mode: 'COPY',
    tables: [],
    options: defaults,
    targetLimitBytes: 2 * 1024 ** 3,
    cloneSchema: false,
    ...extra,
  });
  beforeAll(async () => {
    const env = validateEnv({
      ...parseEnv(readFileSync('.env', 'utf8')),
      ...process.env,
      NODE_ENV: 'test',
    });
    const module = await Test.createTestingModule({
      imports: [AgentConfigModule.forRoot(env), TransferModule],
    }).compile();
    service = module.get(TransferAgentService);
    backup = module.get(BackupService);
    storage = module.get(StorageService);
    instances = module.get(InstancesService);
  }, 120000);
  afterAll(async () => {
    for (const id of owned) await instances.remove(id);
    for (const object of await storage.store.list('backups/transferbenchmark000/'))
      await storage.store.delete(object.key);
    storage.onModuleDestroy();
  }, 180000);
  it('filters dates with UTC boundaries and closes child/parent FKs without copying sibling orders', async () => {
    const a = await create(),
      b = await create();
    const ddl = `CREATE TABLE customers(id int PRIMARY KEY,name text);CREATE TABLE orders(id int PRIMARY KEY,customer_id int REFERENCES customers(id),created_at timestamptz,note text,document jsonb,bytes bytea,tags text[]);CREATE TABLE order_items(order_id int REFERENCES orders(id),line int,PRIMARY KEY(order_id,line));`;
    await sql(a, ddl);
    await sql(b, ddl);
    await sql(
      a,
      `INSERT INTO customers VALUES(1,'customer');INSERT INTO orders VALUES(1,1,'2026-01-01T00:00:00Z','quotes '' tab\t newline\n','{"x":1}',decode('00ff','hex'),ARRAY['a,b','quote"']),(2,1,'2026-01-02T00:00:00Z','new','{}',NULL,NULL),(3,1,NULL,'null date','{}',NULL,NULL);INSERT INTO order_items VALUES(1,1),(1,2),(2,1);`,
    );
    const request = req(a, b, {
      tables: [
        {
          schema: 'public',
          table: 'orders',
          mode: 'RANGE',
          dateColumn: 'created_at',
          from: '2025-12-31T19:00:00-05:00',
          to: '2026-01-02T00:00:00Z',
        },
      ],
    });
    const dry = await service.engine.dryRun(request);
    expect(dry.tables.find((t) => t.table === 'orders')?.rowsPlanned).toBe(1);
    expect(dry.tables.find((t) => t.table === 'order_items')?.rowsPlanned).toBe(2);
    expect(dry.tables.find((t) => t.table === 'customers')?.rowsPlanned).toBe(1);
    const id = randomUUID();
    await service.engine.start(id, request);
    const report = await wait(a, id);
    expect(report.errorMessage).toBeNull();
    expect(report.status).toBe('COMPLETED');
    expect((await sql(b, 'SELECT id FROM orders')).rows).toEqual([{ id: 1 }]);
    for (const t of report.tables) expect(t.sourceChecksum).toBe(t.targetChecksum);
  });
  it('copies self references and nondeferrable cycles, preserves composite PKs and resets identity sequences', async () => {
    const a = await create(),
      b = await create(),
      ddl = `CREATE TABLE nodes(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,parent_id bigint REFERENCES nodes(id));CREATE TABLE cycle_a(id int PRIMARY KEY,b_id int);CREATE TABLE cycle_b(id int PRIMARY KEY,a_id int REFERENCES cycle_a(id));ALTER TABLE cycle_a ADD FOREIGN KEY(b_id) REFERENCES cycle_b(id);CREATE TABLE composite(a int,b text,value text,PRIMARY KEY(a,b));`;
    await sql(a, ddl);
    await sql(b, ddl);
    await sql(
      a,
      `INSERT INTO nodes(id,parent_id) OVERRIDING SYSTEM VALUE VALUES(10,NULL),(11,10);INSERT INTO cycle_a VALUES(1,NULL);INSERT INTO cycle_b VALUES(1,1);UPDATE cycle_a SET b_id=1;INSERT INTO composite VALUES(1,'a,b','value');`,
    );
    const id = randomUUID();
    await service.engine.start(id, req(a, b));
    const r = await wait(a, id);
    expect(r.errorMessage).toBeNull();
    expect(r.status).toBe('COMPLETED');
    expect(
      (await sql(b, 'INSERT INTO nodes(parent_id) VALUES(NULL) RETURNING id')).rows[0].id,
    ).toBe('12');
  });
  it('enforces scheduled row limits after FK expansion before copying any target rows', async () => {
    const a = await create(),
      b = await create();
    for (const id of [a, b])
      await sql(
        id,
        'CREATE TABLE parent(id int PRIMARY KEY);CREATE TABLE child(id int PRIMARY KEY,parent_id int REFERENCES parent(id),at timestamptz)',
      );
    await sql(a, "INSERT INTO parent VALUES(1);INSERT INTO child VALUES(1,1,'2020-01-01')");
    const request = req(a, b, {
      maxRows: 1,
      tables: [
        {
          schema: 'public',
          table: 'child',
          mode: 'RANGE',
          dateColumn: 'at',
          to: '2021-01-01T00:00:00Z',
        },
      ],
    });
    await expect(service.engine.dryRun(request)).rejects.toThrow('maximum rows');
    const id = randomUUID();
    await service.engine.start(id, request);
    const result = await wait(a, id);
    expect(result.status).toBe('FAILED');
    expect((await sql(a, 'SELECT count(*)::int AS n FROM child')).rows[0].n).toBe(1);
    expect((await sql(b, 'SELECT count(*)::int AS n FROM child')).rows[0].n).toBe(0);
  });
  it.each(['FAIL', 'SKIP', 'UPSERT'] as const)(
    'implements %s conflict behavior',
    async (conflict) => {
      const a = await create(),
        b = await create();
      for (const id of [a, b]) await sql(id, 'CREATE TABLE demo(id int PRIMARY KEY,value text)');
      await sql(a, "INSERT INTO demo VALUES(1,'source'),(2,'extra')");
      await sql(b, "INSERT INTO demo VALUES(1,'target')");
      const id = randomUUID();
      await service.engine.start(id, req(a, b, { options: { ...defaults, conflict } }));
      const r = await wait(a, id);
      expect(r.status).toBe(conflict === 'FAIL' ? 'FAILED' : 'COMPLETED');
      expect((await sql(b, 'SELECT value FROM demo WHERE id=1')).rows[0].value).toBe(
        conflict === 'UPSERT' ? 'source' : 'target',
      );
    },
  );
  it('requires a second MOVE authorization and refuses deletion after target tampering', async () => {
    const a = await create(),
      b = await create();
    for (const id of [a, b]) await sql(id, 'CREATE TABLE demo(id int PRIMARY KEY,value text)');
    await sql(a, "INSERT INTO demo VALUES(1,'source')");
    const id = randomUUID();
    await service.engine.start(id, req(a, b, { mode: 'MOVE' }));
    const ready = await wait(a, id, true);
    expect(ready.awaitingConfirmation).toBe(true);
    expect((await sql(a, 'SELECT count(*) FROM demo')).rows[0].count).toBe('1');
    await sql(b, "UPDATE demo SET value='tampered'");
    await service.engine.confirm(a, id, randomUUID());
    const r = await wait(a, id);
    expect(r.status).toBe('FAILED');
    expect(r.errorMessage).toContain('Verification failed');
    expect((await sql(a, 'SELECT count(*) FROM demo')).rows[0].count).toBe('1');
  });
  it('moves only verified rows and refuses concurrent new child rows', async () => {
    const a = await create(),
      b = await create(),
      ddl =
        'CREATE TABLE parent(id int PRIMARY KEY);CREATE TABLE child(id int PRIMARY KEY,parent_id int REFERENCES parent(id))';
    for (const id of [a, b]) await sql(id, ddl);
    await sql(a, 'INSERT INTO parent VALUES(1),(2);INSERT INTO child VALUES(1,1)');
    const id = randomUUID();
    await service.engine.start(
      id,
      req(a, b, { mode: 'MOVE', tables: [{ schema: 'public', table: 'parent', mode: 'ALL' }] }),
    );
    const ready = await wait(a, id, true);
    expect(ready.errorMessage).toBeNull();
    await sql(a, 'INSERT INTO child VALUES(2,1)');
    await service.engine.confirm(a, id, randomUUID());
    const result = await wait(a, id);
    expect(result.status).toBe('FAILED');
    expect((await sql(a, 'SELECT count(*) FROM parent')).rows[0].count).toBe('2');
  });
  it('rejects non-catalog identifiers and incompatible schemas', async () => {
    const a = await create(),
      b = await create();
    await sql(a, 'CREATE TABLE demo(id int PRIMARY KEY)');
    await sql(b, 'CREATE TABLE demo(id text PRIMARY KEY)');
    await expect(
      service.engine.dryRun(
        req(a, b, {
          tables: [{ schema: 'public', table: 'demo; DROP SCHEMA public CASCADE', mode: 'ALL' }],
        }),
      ),
    ).rejects.toThrow('catalog');
    await expect(service.engine.dryRun(req(a, b))).rejects.toThrow('incompatible');
  });
  it('performs a verified MOVE only after separate authorization, retaining rows outside the date interval', async () => {
    const a = await create(),
      b = await create(),
      ddl =
        'CREATE TABLE demo(id int PRIMARY KEY,created_at timestamptz,value text,computed int GENERATED ALWAYS AS(id*2) STORED)';
    for (const id of [a, b]) await sql(id, ddl);
    await sql(
      a,
      "INSERT INTO demo(id,created_at,value) VALUES(1,'2026-01-01','old'),(2,'2026-01-02','new')",
    );
    const id = randomUUID();
    await service.engine.start(
      id,
      req(a, b, {
        mode: 'MOVE',
        tables: [
          {
            schema: 'public',
            table: 'demo',
            mode: 'RANGE',
            dateColumn: 'created_at',
            from: '2026-01-01',
            to: '2026-01-02',
          },
        ],
      }),
    );
    const ready = await wait(a, id, true);
    expect(ready.errorMessage).toBeNull();
    expect(ready.awaitingConfirmation).toBe(true);
    await service.engine.confirm(a, id, randomUUID());
    const result = await wait(a, id);
    expect(result.errorMessage).toBeNull();
    expect(result.status).toBe('COMPLETED');
    expect(result.tables[0]?.rowsDeleted).toBe(1);
    expect((await sql(a, 'SELECT id FROM demo')).rows).toEqual([{ id: 2 }]);
    expect((await sql(b, 'SELECT id,computed FROM demo')).rows).toEqual([{ id: 1, computed: 2 }]);
  });
  it('cancels without source deletion and rejects a later start for a pre-cancelled id', async () => {
    const a = await create(),
      b = await create();
    for (const id of [a, b]) await sql(id, 'CREATE TABLE demo(id int PRIMARY KEY,value text)');
    await sql(a, "INSERT INTO demo SELECT g,repeat('x',1000) FROM generate_series(1,10000)g");
    const id = randomUUID();
    await service.engine.start(
      id,
      req(a, b, {
        mode: 'MOVE',
        options: { ...defaults, batchRows: 100, bytesPerSecond: 1024 * 1024 },
      }),
    );
    for (let i = 0; i < 200; i++) {
      const r = await service.engine.status(a, id);
      if (r.tables.some((t) => t.rowsCopied > 0)) break;
      await new Promise((r) => setTimeout(r, 20));
    }
    await service.engine.cancel(a, id);
    const r = await wait(a, id);
    expect(r.status).toBe('CANCELLED');
    expect((await sql(a, 'SELECT count(*) FROM demo')).rows[0].count).toBe('10000');
    const cancelled = randomUUID();
    expect((await service.engine.cancel(a, cancelled)).status).toBe('CANCELLED');
    await expect(service.engine.start(cancelled, req(a, b))).rejects.toThrow('bound');
  });
  it('refuses deletion if the app updates a selected source row after copying', async () => {
    const a = await create(),
      b = await create();
    for (const id of [a, b]) await sql(id, 'CREATE TABLE demo(id int PRIMARY KEY,value text)');
    await sql(a, "INSERT INTO demo VALUES(1,'old')");
    const id = randomUUID();
    await service.engine.start(id, req(a, b, { mode: 'MOVE' }));
    await wait(a, id, true);
    await sql(a, "UPDATE demo SET value='application update'");
    await service.engine.confirm(a, id, randomUUID());
    const r = await wait(a, id);
    expect(r.status).toBe('FAILED');
    expect((await sql(a, 'SELECT count(*) FROM demo')).rows[0].count).toBe('1');
  });
  it('resumes idempotently after the agent process is killed mid-copy', async () => {
    const a = await create(),
      b = await create();
    for (const id of [a, b]) await sql(id, 'CREATE TABLE demo(id int PRIMARY KEY,value text)');
    await sql(a, "INSERT INTO demo SELECT g,repeat('x',2048) FROM generate_series(1,10000)g");
    const id = randomUUID(),
      request = req(a, b, {
        options: { ...defaults, batchRows: 1000, bytesPerSecond: 1024 * 1024 },
      });
    const backend: Record<string, unknown> = {};
    for (const instance of [a, b]) {
      const info = await instances.backendOf(instance);
      backend[instance] = {
        host: '127.0.0.1',
        port: info.port,
        database: info.databaseName,
        user: ADMIN_ROLE,
        password: info.adminPassword,
      };
    }
    const runner = `const {Client}=require('pg');const {TransferEngine}=require('./dist/transfer/engine');const backends=JSON.parse(process.env.SPX_TEST_BACKENDS),request=JSON.parse(process.env.SPX_TEST_REQUEST);delete process.env.SPX_TEST_BACKENDS;delete process.env.SPX_TEST_REQUEST;const connect=async(id,name)=>{const c=new Client({...backends[id],application_name:name,options:'-c timezone=UTC -c default_transaction_read_only=off'});c.on('error',()=>{});await c.connect();return c;};const engine=new TransferEngine(connect,async()=>{});engine.start(process.env.SPX_TEST_JOB,request).catch(()=>process.exit(1));setInterval(()=>{},1000);`;
    const child = spawn(process.execPath, ['-e', runner], {
      cwd: process.cwd(),
      windowsHide: true,
      stdio: 'ignore',
      env: {
        ...process.env,
        SPX_TEST_BACKENDS: JSON.stringify(backend),
        SPX_TEST_REQUEST: JSON.stringify(request),
        SPX_TEST_JOB: id,
      },
    });
    const probe = await connect(a);
    let committed = false;
    try {
      for (let n = 0; n < 1200; n++) {
        const exists = await probe.query("SELECT to_regclass('spernix_transfer.jobs') AS name");
        if (exists.rows[0].name) {
          const row = await probe.query('SELECT report FROM spernix_transfer.jobs WHERE id=$1', [
            id,
          ]);
          if (row.rows[0]?.report.tables.some((t: { rowsCopied: number }) => t.rowsCopied > 0)) {
            committed = true;
            break;
          }
        }
        if (child.exitCode !== null)
          throw new Error('Child transfer process exited before a committed batch');
        await new Promise((r) => setTimeout(r, 50));
      }
      expect(committed).toBe(true);
      child.kill('SIGKILL');
      await new Promise<void>((r) => child.once('exit', () => r()));
      const result = await wait(a, id);
      expect(result.errorMessage).toBeNull();
      expect(result.status).toBe('COMPLETED');
      expect(result.tables[0]?.rowsCopied).toBe(10000);
      expect(result.tables[0]?.sourceChecksum).toBe(result.tables[0]?.targetChecksum);
      expect((await sql(b, 'SELECT count(*) FROM demo')).rows[0].count).toBe('10000');
    } finally {
      child.kill('SIGKILL');
      await probe.end();
    }
  });
  it('rejects always-enabled side-effect triggers and preserves microsecond UTC boundaries', async () => {
    const a = await create(),
      b = await create();
    for (const id of [a, b])
      await sql(id, 'CREATE TABLE demo(id int PRIMARY KEY,created_at timestamptz)');
    await sql(
      a,
      "INSERT INTO demo VALUES(1,'2026-01-01T00:00:00.000001Z'),(2,'2026-01-01T00:00:00.000002Z')",
    );
    const request = req(a, b, {
      tables: [
        {
          schema: 'public',
          table: 'demo',
          mode: 'RANGE',
          dateColumn: 'created_at',
          from: '2026-01-01T00:00:00.000001Z',
          to: '2026-01-01T00:00:00.000002Z',
        },
      ],
    });
    expect((await service.engine.dryRun(request)).tables[0]?.rowsPlanned).toBe(1);
    await sql(
      b,
      'CREATE FUNCTION side_effect() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN RETURN NEW; END$$;CREATE TRIGGER unsafe BEFORE INSERT ON demo FOR EACH ROW EXECUTE FUNCTION side_effect();ALTER TABLE demo ENABLE ALWAYS TRIGGER unsafe',
    );
    await expect(service.engine.dryRun(request)).rejects.toThrow('incompatible');
  });
  (process.env.RUN_TRANSFER_BENCHMARK === '1' ? it : it.skip)(
    'benchmarks a real 1 GiB table and moves a date-filtered quarter with an encrypted backup',
    async () => {
      const a = await create(),
        b = await create();
      for (const id of [a, b])
        await sql(
          id,
          'CREATE TABLE events(id int PRIMARY KEY,created_at timestamptz NOT NULL,payload text)',
        );
      await sql(
        a,
        "ALTER TABLE events ALTER COLUMN payload SET STORAGE EXTERNAL;INSERT INTO events SELECT g,'2026-01-01'::timestamptz+(g%4)*interval '1 day',repeat(md5(g::text),128) FROM generate_series(1,262144)g;ANALYZE events",
      );
      const sourceBytes = Number(
        (await sql(a, "SELECT pg_total_relation_size('events')::text AS n")).rows[0].n,
      );
      expect(sourceBytes).toBeGreaterThanOrEqual(1024 ** 3);
      const reader = await connect(a),
        latency = async () => {
          const start = performance.now();
          await reader.query('SELECT count(*) FROM events WHERE id BETWEEN 1000 AND 1100');
          return performance.now() - start;
        };
      const before: number[] = [];
      for (let n = 0; n < 40; n++) before.push(await latency());
      global.gc?.();
      const baseline = process.memoryUsage().rss,
        samples: { phase: string; rss: number; rows: number }[] = [],
        during: number[] = [];
      const id = randomUUID(),
        request = req(a, b, {
          mode: 'MOVE',
          tables: [
            {
              schema: 'public',
              table: 'events',
              mode: 'RANGE',
              dateColumn: 'created_at',
              from: '2026-01-01',
              to: '2026-01-02',
            },
          ],
          options: { ...defaults, batchRows: 1000 },
        });
      await service.engine.start(id, request);
      let ready: TransferReport | undefined;
      try {
        for (let n = 0; n < 2400; n++) {
          const report = await service.engine.status(a, id);
          if (n % 4 === 0) {
            global.gc?.();
            samples.push({
              phase: report.status,
              rss: process.memoryUsage().rss,
              rows: report.tables[0]?.rowsCopied ?? 0,
            });
          }
          if (report.status === 'COPYING') during.push(await latency());
          if (report.awaitingConfirmation) {
            ready = report;
            break;
          }
          if (['FAILED', 'CANCELLED'].includes(report.status))
            throw new Error(report.errorMessage ?? report.status);
          await new Promise((r) => setTimeout(r, 100));
        }
        expect(ready?.awaitingConfirmation).toBe(true);
        expect(ready!.tables[0]?.rowsVerified).toBe(65536);
        expect(ready!.tables[0]?.sourceChecksum).toBe(ready!.tables[0]?.targetChecksum);
        await storage.store.ensureBucket();
        const backupId = randomUUID(),
          objectKey = 'backups/transferbenchmark000/' + backupId;
        await backup.startBackup(a, {
          backupId,
          type: 'FULL',
          format: 'CUSTOM',
          uploadTarget: { key: objectKey },
        });
        let state = backup.status(backupId);
        for (let n = 0; n < 1800 && !['completed', 'failed'].includes(state.status); n++) {
          await new Promise((r) => setTimeout(r, 100));
          state = backup.status(backupId);
        }
        expect(state.error).toBeFalsy();
        expect(state.status).toBe('completed');
        const encrypted = await storage.store.get(objectKey);
        const first = await encrypted[Symbol.asyncIterator]().next();
        expect(
          Buffer.from(first.value as Uint8Array)
            .subarray(0, 5)
            .toString(),
        ).not.toBe('PGDMP');
        encrypted.destroy();
        await service.engine.confirm(a, id, backupId);
        const result = await wait(a, id);
        expect(result.errorMessage).toBeNull();
        expect(result.status).toBe('COMPLETED');
        expect(result.tables[0]?.rowsDeleted).toBe(65536);
        expect((await sql(a, 'SELECT count(*) FROM events')).rows[0].count).toBe('196608');
        expect((await sql(b, 'SELECT count(*) FROM events')).rows[0].count).toBe('65536');
        const median = (values: number[]) =>
          [...values].sort((x, y) => x - y)[Math.floor(values.length / 2)] ?? 0;
        const copySamples = samples.filter((s) => s.phase === 'COPYING'),
          peak = Math.max(baseline, ...samples.map((s) => s.rss));
        const metrics = {
          sourceBytes,
          payloadBytes: 262144 * 4096,
          selectedRows: 65536,
          remainingSourceRows: 196608,
          targetRows: 65536,
          wireBytes: result.bytes,
          copyingMs: result.timings?.copyingMs,
          mbPerSecond: result.bytes / 1024 ** 2 / ((result.timings?.copyingMs ?? 1) / 1000),
          rssBaselineBytes: baseline,
          rssPeakBytes: peak,
          rssIncreaseBytes: peak - baseline,
          copyRssSamples: copySamples,
          sourceReadMedianBeforeMs: median(before),
          sourceReadMedianDuringMs: median(during),
          sourceReadImpactPercent: (median(during) / median(before) - 1) * 100,
          sourceChecksum: result.tables[0]?.sourceChecksum,
          targetChecksum: result.tables[0]?.targetChecksum,
          sourcePrimaryChecksum: result.tables[0]?.sourceKeyChecksum,
          targetPrimaryChecksum: result.tables[0]?.targetKeyChecksum,
          encryptedBackupStatus: state.status,
          rowsDeleted: result.tables[0]?.rowsDeleted,
          timings: result.timings,
        };
        expect(peak - baseline).toBeLessThan(128 * 1024 ** 2);
        expect(during.length).toBeGreaterThan(0);
        const dir = resolve(process.cwd(), '../../docs/reports');
        mkdirSync(dir, { recursive: true });
        writeFileSync(
          resolve(dir, 'transfer-benchmark-2026-11-16.json'),
          JSON.stringify(metrics, null, 2) + '\n',
        );
        console.log(
          'TRANSFER_BENCHMARK ' +
            JSON.stringify({ ...metrics, copyRssSamples: copySamples.length }),
        );
        await storage.store.delete(objectKey);
      } finally {
        await reader.end();
      }
    },
    360000,
  );
});
