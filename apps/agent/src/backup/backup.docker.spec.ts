/**
 * Docker integration tests for backups, restores and exports: real Postgres, real helper
 * containers, real MinIO (docker compose up, `pnpm infra:up`).
 *   RUN_DOCKER_TESTS=1 pnpm --filter @pg-pilot/agent test:docker backup
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { parseEnv } from 'node:util';
import { createDecryptStream, createHashStream } from '@pg-pilot/storage';
import { Test } from '@nestjs/testing';
import type { AgentInstanceSpec, AgentOperation } from '@pg-pilot/types';
import { unzipSync } from 'fflate';
import { AgentError } from '../common/agent-error';
import { AgentConfigModule } from '../config/config.module';
import { validateEnv } from '../config/env';
import { InstancesModule } from '../instances/instances.module';
import { InstancesService } from '../instances/instances.service';
import { ADMIN_ROLE, ownerRoleName, withClient } from '../instances/tenant';
import Docker from 'dockerode';
import { Client } from 'pg';
import { BackupModule } from './backup.module';
import { BackupService } from './backup.service';
import { HelperService } from './helper.service';
import { StorageService } from './storage.service';

const describeDocker = process.env.RUN_DOCKER_TESTS === '1' ? describe : describe.skip;

function newSpec(): AgentInstanceSpec {
  const suffix = randomBytes(6).toString('hex');
  return {
    kind: 'SHARED_DATABASE',
    postgresVersion: '16',
    databaseName: `spx_b_${suffix}`,
    roleName: `spx_br_${suffix}`,
    password: randomBytes(24).toString('base64url'),
    cpuLimit: 0.5,
    memoryLimitMb: 512,
    maxConnections: 20,
  };
}

const key = (kind: 'backups' | 'exports' = 'backups') =>
  `${kind}/abcdefghijklmnopqrst/${randomUUID()}`;

describeDocker('backups against real Docker, Postgres and MinIO', () => {
  let instances: InstancesService;
  let backups: BackupService;
  let helpers: HelperService;
  let storage: StorageService;
  const created: string[] = [];
  const objects: string[] = [];

  async function newInstance() {
    const id = randomUUID();
    const spec = newSpec();
    await instances.ensure(id, spec);
    created.push(id);
    return { id, spec };
  }

  /** Runs SQL as the project's owner role, the way the project itself would. */
  async function sql(id: string, text: string) {
    const backend = await instances.backendOf(id);
    return withClient(
      { port: backend.port, password: backend.adminPassword, database: backend.databaseName },
      async (client) => {
        await client.query(`SET ROLE ${ownerRoleName(backend.roleName)}`);
        return client.query(text);
      },
    );
  }

  async function wait(operationId: string, timeoutMs = 240_000): Promise<AgentOperation> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const operation = backups.status(operationId);
      if (operation.status !== 'running') return operation;
      if (Date.now() > deadline) throw new Error('operation timed out');
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
  }

  async function backup(id: string, type: 'FULL' | 'SCHEMA_ONLY', format: 'CUSTOM' | 'SQL') {
    const backupId = randomUUID();
    const objectKey = key();
    objects.push(objectKey);
    await backups.startBackup(id, { backupId, type, format, uploadTarget: { key: objectKey } });
    return { operation: await wait(backupId), key: objectKey, backupId };
  }

  async function restore(
    targetId: string,
    source: { key: string; checksum: string },
    format: 'CUSTOM' | 'SQL',
  ) {
    await backups.startRestore(targetId, {
      backupId: randomUUID(),
      format,
      downloadFrom: { key: source.key, checksumSha256: source.checksum },
      targetInstance: targetId,
    });
    return wait(`restore-${targetId}`);
  }

  async function readObject(objectKey: string): Promise<Buffer> {
    const parts: Buffer[] = [];
    for await (const part of await storage.store.get(objectKey)) parts.push(part as Buffer);
    return Buffer.concat(parts);
  }

  async function decrypted(objectKey: string): Promise<Buffer> {
    const parts: Buffer[] = [];
    const stream = (await storage.store.get(objectKey)).pipe(createDecryptStream(storage.masters));
    for await (const part of stream) parts.push(part as Buffer);
    return Buffer.concat(parts);
  }

  /** What `pg_dump --schema-only` would show, compared through the catalog. */
  async function schemaOf(id: string): Promise<unknown> {
    const columns = await sql(
      id,
      `SELECT table_schema, table_name, column_name, data_type, is_nullable, column_default
         FROM information_schema.columns WHERE table_schema = 'public' ORDER BY 1, 2, ordinal_position`,
    );
    const indexes = await sql(
      id,
      `SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' ORDER BY 1`,
    );
    const constraints = await sql(
      id,
      `SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint
        WHERE connamespace = 'public'::regnamespace ORDER BY 1`,
    );
    const views = await sql(
      id,
      `SELECT viewname, definition FROM pg_views WHERE schemaname = 'public' ORDER BY 1`,
    );
    const functions = await sql(
      id,
      `SELECT proname, pg_get_functiondef(oid) AS def FROM pg_proc
        WHERE pronamespace = 'public'::regnamespace AND prokind = 'f'
          AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = pg_proc.oid AND d.deptype = 'e') ORDER BY 1`,
    );
    const enums = await sql(
      id,
      `SELECT t.typname, array_agg(e.enumlabel ORDER BY e.enumsortorder) AS labels
         FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid GROUP BY 1 ORDER BY 1`,
    );
    const extensions = await sql(id, `SELECT extname FROM pg_extension ORDER BY 1`);
    const sequences = await sql(
      id,
      `SELECT sequencename, last_value FROM pg_sequences WHERE schemaname = 'public' ORDER BY 1`,
    );
    return {
      columns: columns.rows,
      indexes: indexes.rows,
      constraints: constraints.rows,
      views: views.rows,
      functions: functions.rows,
      enums: enums.rows,
      extensions: extensions.rows,
      sequences: sequences.rows,
    };
  }

  const counts = async (id: string) =>
    (
      await sql(
        id,
        `SELECT (SELECT count(*) FROM customers)::int AS customers,
                (SELECT count(*) FROM orders)::int AS orders,
                (SELECT count(*) FROM blobs)::int AS blobs`,
      )
    ).rows[0];

  let source: { id: string; spec: AgentInstanceSpec };
  let full: Awaited<ReturnType<typeof backup>>;

  beforeAll(async () => {
    const fromFile = existsSync('.env') ? parseEnv(readFileSync('.env', 'utf8')) : {};
    const env = validateEnv({ ...fromFile, ...process.env, NODE_ENV: 'test' });
    const moduleRef = await Test.createTestingModule({
      imports: [AgentConfigModule.forRoot(env), InstancesModule, BackupModule],
    }).compile();
    await moduleRef.init();
    instances = moduleRef.get(InstancesService);
    backups = moduleRef.get(BackupService);
    helpers = moduleRef.get(HelperService);
    storage = moduleRef.get(StorageService);
    await storage.store.ensureBucket();

    source = await newInstance();
    await sql(
      source.id,
      `CREATE EXTENSION pgcrypto;
       CREATE TYPE mood AS ENUM ('sad', 'ok', 'happy');
       CREATE TABLE customers (id serial PRIMARY KEY, email text NOT NULL UNIQUE, mood mood DEFAULT 'ok', note text);
       CREATE TABLE orders (id bigserial PRIMARY KEY, customer_id int NOT NULL REFERENCES customers(id) ON DELETE CASCADE, total numeric(10,2), placed timestamptz DEFAULT now());
       CREATE INDEX orders_customer_idx ON orders (customer_id, placed DESC);
       CREATE TABLE blobs (id int PRIMARY KEY, data bytea, doc jsonb, tags text[]);
       CREATE VIEW big_orders AS SELECT * FROM orders WHERE total > 100;
       CREATE FUNCTION double_it(x int) RETURNS int LANGUAGE sql IMMUTABLE AS 'SELECT x * 2';
       INSERT INTO customers (email, mood, note) SELECT 'user' || g || '@example.com', (ARRAY['sad','ok','happy'])[1 + g % 3]::mood,
          CASE g % 5 WHEN 0 THEN NULL WHEN 1 THEN 'plain' WHEN 2 THEN 'comma, here' WHEN 3 THEN E'quote " and\\nnewline' ELSE 'ünïcödé ✓ 日本語' END
          FROM generate_series(1, 120) g;
       INSERT INTO orders (customer_id, total) SELECT 1 + g % 120, round((random() * 300)::numeric, 2) FROM generate_series(1, 500) g;
       INSERT INTO blobs VALUES (1, '\\xdeadbeef', '{"a":[1,2,{"b":null}]}', ARRAY['x','y z','q"uote']), (2, NULL, NULL, NULL);`,
    );
    full = await backup(source.id, 'FULL', 'CUSTOM');
  }, 480_000);

  afterAll(async () => {
    for (const id of created) await instances.remove(id).catch(() => undefined);
    for (const objectKey of objects) await storage.store.delete(objectKey).catch(() => undefined);
    await helpers.sweep(0).catch(() => undefined);
  });

  it('full backup: stored encrypted, checksum matches, plaintext never stored', async () => {
    expect(full.operation.status).toBe('completed');
    expect(full.operation.sizeBytes).toBeGreaterThan(1000);
    expect(full.operation.encryptionKeyId).toBe('v1');
    const stored = await readObject(full.key);
    expect(stored.subarray(0, 5).toString()).toBe('SPXE1');
    expect(stored.length).toBe(full.operation.sizeBytes);
    const hash = createHashStream();
    await new Promise((resolve, reject) => {
      Readable.from([stored]).pipe(hash).on('finish', resolve).on('error', reject);
      hash.resume();
    });
    expect(hash.digest()).toBe(full.operation.checksumSha256);
    expect(stored.includes('PGDMP')).toBe(false);
    expect(stored.includes('customers')).toBe(false);
    // Decrypting gives a real custom-format dump.
    expect((await decrypted(full.key)).subarray(0, 5).toString()).toBe('PGDMP');
    expect(await helpers.list()).toEqual([]);
  });

  it('restores into a new instance: same schema, same rows, owned by the new owner role', async () => {
    const target = await newInstance();
    const result = await restore(
      target.id,
      { key: full.key, checksum: full.operation.checksumSha256! },
      'CUSTOM',
    );
    expect(result.error ?? 'no error').toBe('no error');
    expect(result).toMatchObject({ status: 'completed' });
    expect(await schemaOf(target.id)).toEqual(await schemaOf(source.id));
    expect(await counts(target.id)).toEqual({ customers: 120, orders: 500, blobs: 2 });
    expect(await counts(target.id)).toEqual(await counts(source.id));
    const owner = await sql(
      target.id,
      `SELECT DISTINCT tableowner FROM pg_tables WHERE schemaname = 'public'`,
    );
    expect(owner.rows).toEqual([{ tableowner: ownerRoleName(target.spec.roleName) }]);
    // Sequences carry on from where they were.
    const next = await sql(
      target.id,
      `INSERT INTO customers (email) VALUES ('new@example.com') RETURNING id`,
    );
    expect(next.rows[0].id).toBe(121);
    // Values survive exactly: bytea, jsonb, arrays, text with quotes and newlines.
    const blob = await sql(
      target.id,
      `SELECT encode(data, 'hex') AS hex, doc, tags FROM blobs WHERE id = 1`,
    );
    expect(blob.rows[0]).toEqual({
      hex: 'deadbeef',
      doc: { a: [1, 2, { b: null }] },
      tags: ['x', 'y z', 'q"uote'],
    });
    expect(await helpers.list()).toEqual([]);
  }, 300_000);

  it('plain SQL format and schema-only backups restore too', async () => {
    const sqlBackup = await backup(source.id, 'FULL', 'SQL');
    expect(sqlBackup.operation.status).toBe('completed');
    expect((await decrypted(sqlBackup.key)).toString().includes('CREATE TABLE')).toBe(true);
    const target = await newInstance();
    const restored = await restore(
      target.id,
      { key: sqlBackup.key, checksum: sqlBackup.operation.checksumSha256! },
      'SQL',
    );
    expect(restored.error ?? 'no error').toBe('no error');
    expect(restored.status).toBe('completed');
    expect(await counts(target.id)).toEqual(await counts(source.id));
    expect(await schemaOf(target.id)).toEqual(await schemaOf(source.id));

    const schemaOnly = await backup(source.id, 'SCHEMA_ONLY', 'CUSTOM');
    const empty = await newInstance();
    expect(
      (
        await restore(
          empty.id,
          { key: schemaOnly.key, checksum: schemaOnly.operation.checksumSha256! },
          'CUSTOM',
        )
      ).status,
    ).toBe('completed');
    expect(await counts(empty.id)).toEqual({ customers: 0, orders: 0, blobs: 0 });
    expect(((await schemaOf(empty.id)) as { columns: unknown[] }).columns).toHaveLength(
      ((await schemaOf(source.id)) as { columns: unknown[] }).columns.length,
    );
  }, 400_000);

  it('a damaged backup fails with an integrity error and changes nothing', async () => {
    const stored = await readObject(full.key);
    stored[Math.floor(stored.length / 2)] = stored[Math.floor(stored.length / 2)]! ^ 0x01;
    const damagedKey = key();
    objects.push(damagedKey);
    await storage.store.put(damagedKey, Readable.from([stored]));
    const target = await newInstance();
    // The recorded checksum no longer matches: caught before anything is restored.
    const result = await restore(
      target.id,
      { key: damagedKey, checksum: full.operation.checksumSha256! },
      'CUSTOM',
    );
    expect(result).toMatchObject({ status: 'failed', errorCode: 'integrity' });
    expect(
      (await sql(target.id, `SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'public'`))
        .rows[0].n,
    ).toBe(0);
    expect(await helpers.list()).toEqual([]);

    // Even with a matching checksum (an attacker who also rewrote it), decryption catches it.
    const hash = createHashStream();
    await new Promise((resolve) => {
      Readable.from([stored]).pipe(hash).on('finish', resolve);
      hash.resume();
    });
    const other = await newInstance();
    const second = await restore(other.id, { key: damagedKey, checksum: hash.digest() }, 'CUSTOM');
    expect(second).toMatchObject({ status: 'failed', errorCode: 'integrity' });
    expect(await helpers.list()).toEqual([]);
  }, 400_000);

  it('refuses to restore into an instance that already holds data', async () => {
    const error = await backups
      .startRestore(source.id, {
        backupId: randomUUID(),
        format: 'CUSTOM',
        downloadFrom: { key: full.key, checksumSha256: full.operation.checksumSha256! },
        targetInstance: source.id,
      })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AgentError);
    expect((error as AgentError).status).toBe(409);
    expect(await counts(source.id)).toEqual({ customers: 120, orders: 500, blobs: 2 });
  });

  it('removes the helper container after success and after a forced failure', async () => {
    expect(await helpers.list()).toEqual([]);
    await sql(
      source.id,
      `CREATE TABLE filler AS SELECT g, md5(g::text) AS h FROM generate_series(1, 400000) g`,
    );
    const backupId = randomUUID();
    const objectKey = key();
    objects.push(objectKey);
    await backups.startBackup(source.id, {
      backupId,
      type: 'FULL',
      format: 'CUSTOM',
      uploadTarget: { key: objectKey },
    });
    // Kill the helper while it runs.
    let killed = false;
    for (let i = 0; i < 100 && !killed; i++) {
      const [id] = await helpers.list();
      if (id) {
        killed = true;
        await new Docker()
          .getContainer(id)
          .kill()
          .catch(() => undefined);
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const result = await wait(backupId);
    expect(killed).toBe(true);
    expect(result.status).toBe('failed');
    expect(await helpers.list()).toEqual([]);
    // No half-written object is left at the final key.
    expect(await storage.store.head(objectKey)).toBeNull();
    await sql(source.id, 'DROP TABLE filler');
  }, 300_000);

  it('allows one backup or export per instance at a time', async () => {
    await sql(
      source.id,
      `CREATE TABLE filler2 AS SELECT g, md5(g::text) AS h FROM generate_series(1, 300000) g`,
    );
    const first = randomUUID();
    const firstKey = key();
    objects.push(firstKey);
    await backups.startBackup(source.id, {
      backupId: first,
      type: 'FULL',
      format: 'CUSTOM',
      uploadTarget: { key: firstKey },
    });
    const second = await backups
      .startBackup(source.id, {
        backupId: randomUUID(),
        type: 'FULL',
        format: 'SQL',
        uploadTarget: { key: key() },
      })
      .catch((e: unknown) => e);
    expect((second as AgentError).status).toBe(429);
    expect((await wait(first)).status).toBe('completed');
    await sql(source.id, 'DROP TABLE filler2');
  }, 300_000);

  describe('exports', () => {
    async function runExport(
      id: string,
      kind: 'CSV_ZIP' | 'JSON_LINES_ZIP',
      tables: string[] = [],
    ) {
      const exportId = randomUUID();
      const objectKey = key('exports');
      objects.push(objectKey);
      await backups.startExport(id, { exportId, kind, tables, uploadTarget: { key: objectKey } });
      return { operation: await wait(exportId), key: objectKey };
    }
    const unzip = async (objectKey: string) => {
      const files = unzipSync(new Uint8Array(await decrypted(objectKey)));
      return Object.fromEntries(
        Object.entries(files).map(([name, bytes]) => [name, Buffer.from(bytes).toString('utf8')]),
      );
    };

    let tricky: { id: string };
    beforeAll(async () => {
      tricky = await newInstance();
      await sql(
        tricky.id,
        `CREATE TABLE "we ird""name" (id int PRIMARY KEY, "co,l" text, data bytea, at timestamptz, n numeric, j jsonb, nothing text);
         INSERT INTO "we ird""name" VALUES
          (1, 'a,b', '\\x00ff10', '2026-01-02 03:04:05.678+00', 12345678901234567890.123456789, '{"k":"v"}', NULL),
          (2, E'say "hi"\\nsecond line', NULL, NULL, -1, NULL, ''),
          (3, 'ünïcödé ✓ 日本語 🚀', '\\x', '2026-12-31 23:59:59+02', 0, '[1,2]', 'null');
         CREATE TABLE plain_t (id int PRIMARY KEY);
         INSERT INTO plain_t SELECT g FROM generate_series(1, 3) g;`,
      );
    });

    it('CSV zip: header, quoting, NULL vs empty, unicode, bytea and timestamps', async () => {
      const result = await runExport(tricky.id, 'CSV_ZIP');
      expect(result.operation.status).toBe('completed');
      const files = await unzip(result.key);
      expect(Object.keys(files).sort()).toEqual(['public.plain_t.csv', 'public.we_ird_name.csv']);
      const csv = files['public.we_ird_name.csv']!;
      expect(csv.split('\n')[0]).toBe('id,"co,l",data,at,n,j,nothing');
      expect(csv).toContain(
        '1,"a,b",\\x00ff10,2026-01-02 03:04:05.678+00,12345678901234567890.123456789,"{""k"": ""v""}",',
      );
      expect(csv).toContain('2,"say ""hi""\nsecond line",,,-1,,""'); // NULL is empty, '' is quoted
      expect(csv).toContain('3,ünïcödé ✓ 日本語 🚀,\\x,2026-12-31 21:59:59+00,0,"[1, 2]",null');
      expect(files['public.plain_t.csv']).toBe('id\n1\n2\n3\n');
      expect(await helpers.list()).toEqual([]);
    });

    it('JSON Lines zip: one valid object per line', async () => {
      const result = await runExport(tricky.id, 'JSON_LINES_ZIP', ['public.we ird"name']);
      expect(result.operation.status).toBe('completed');
      const files = await unzip(result.key);
      expect(Object.keys(files)).toEqual(['public.we_ird_name.jsonl']);
      const rows = files['public.we_ird_name.jsonl']!.trim()
        .split('\n')
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      expect(rows).toHaveLength(3);
      expect(rows[0]).toMatchObject({
        id: 1,
        'co,l': 'a,b',
        data: '\\x00ff10',
        n: 1.2345678901234567e19,
        j: { k: 'v' },
        nothing: null,
      });
      expect(rows[1]).toMatchObject({ 'co,l': 'say "hi"\nsecond line', nothing: '' });
      expect(rows[2]).toMatchObject({ 'co,l': 'ünïcödé ✓ 日本語 🚀', j: [1, 2], nothing: 'null' });
    });

    it('rejects table names that are not in the catalog', async () => {
      const exportId = randomUUID();
      const objectKey = key('exports');
      await backups.startExport(tricky.id, {
        exportId,
        kind: 'CSV_ZIP',
        tables: ['public.plain_t"; DROP TABLE plain_t; --'],
        uploadTarget: { key: objectKey },
      });
      expect(await wait(exportId)).toMatchObject({ status: 'failed' });
      expect(await storage.store.head(objectKey)).toBeNull();
      expect((await sql(tricky.id, 'SELECT count(*)::int AS n FROM plain_t')).rows[0].n).toBe(3);
    });

    it('is one consistent snapshot even while a writer commits', async () => {
      const inst = await newInstance();
      await sql(
        inst.id,
        `CREATE TABLE a (id int PRIMARY KEY, pad text); CREATE TABLE b (id int PRIMARY KEY, pad text);
        INSERT INTO a SELECT g, repeat('x', 200) FROM generate_series(1, 150000) g;
        INSERT INTO b SELECT g, repeat('y', 200) FROM generate_series(1, 150000) g;`,
      );
      const backend = await instances.backendOf(inst.id);
      const writer = new Client({
        host: '127.0.0.1',
        port: backend.port,
        user: ADMIN_ROLE,
        password: backend.adminPassword,
        database: backend.databaseName,
      });
      await writer.connect();
      let next = 150001;
      let writing = true;
      const loop = (async () => {
        while (writing) {
          await writer.query('BEGIN');
          await writer.query(`SET LOCAL ROLE ${ownerRoleName(backend.roleName)}`);
          await writer.query('INSERT INTO a VALUES ($1, $2)', [next, 'w']);
          await writer.query('INSERT INTO b VALUES ($1, $2)', [next, 'w']);
          await writer.query('COMMIT');
          next++;
        }
      })();
      const result = await runExport(inst.id, 'CSV_ZIP');
      writing = false;
      await loop;
      await writer.end();
      expect(result.operation.status).toBe('completed');
      expect(next).toBeGreaterThan(150001); // the writer really ran during the export
      const files = await unzip(result.key);
      const lines = (name: string) => files[name]!.trim().split('\n').length - 1;
      expect(lines('public.a.csv')).toBe(lines('public.b.csv'));
    }, 300_000);

    it('stops at the size cap and leaves no object', async () => {
      const fromFile = existsSync('.env') ? parseEnv(readFileSync('.env', 'utf8')) : {};
      const env = validateEnv({
        ...fromFile,
        ...process.env,
        NODE_ENV: 'test',
        EXPORT_MAX_BYTES: '2000',
      });
      const small = await Test.createTestingModule({
        imports: [AgentConfigModule.forRoot(env), InstancesModule, BackupModule],
      }).compile();
      await small.init();
      const inst = await newInstance();
      await sql(
        inst.id,
        `CREATE TABLE big AS SELECT g, md5(random()::text) || md5(random()::text) AS h FROM generate_series(1, 5000) g`,
      );
      const exportId = randomUUID();
      const objectKey = key('exports');
      await small.get(BackupService).startExport(inst.id, {
        exportId,
        kind: 'CSV_ZIP',
        tables: [],
        uploadTarget: { key: objectKey },
      });
      let operation = small.get(BackupService).status(exportId);
      while (operation.status === 'running') {
        await new Promise((resolve) => setTimeout(resolve, 200));
        operation = small.get(BackupService).status(exportId);
      }
      expect(operation).toMatchObject({ status: 'failed', errorCode: 'too_large' });
      expect(await storage.store.head(objectKey)).toBeNull();
      await small.close();
    }, 120_000);
  });
});
