import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { Readable } from 'node:stream';
import { Test } from '@nestjs/testing';
import type { AgentInstanceSpec, EditorSession } from '@pg-pilot/types';
import { AgentConfigModule } from '../config/config.module';
import { validateEnv } from '../config/env';
import { InstancesModule } from '../instances/instances.module';
import { InstancesService } from '../instances/instances.service';
import { QueryModule } from '../query/query.module';
import { QueryService } from '../query/query.service';
import { page, apply } from './rows';
import { importRows } from './import';
import { structurePlan, applyStructure } from './structure';
import { graph } from './graph';
import { bootstrap } from './bootstrap';
import { seedProfileTables } from '../transfer/profile-fixtures';
import { withClient } from '../instances/tenant';
import { exportRows } from './export';
import { QuotaAgentService } from '../quota/quota.service';
import type { EditorStructureOperation } from '@pg-pilot/types';

const docker = process.env.RUN_DOCKER_TESTS === '1' ? describe : describe.skip;
docker.each(['SHARED_DATABASE', 'DEDICATED_CONTAINER'] as const)('Table editor (%s)', (kind) => {
  let instances: InstancesService, query: QueryService;
  const id = randomUUID(),
    suffix = randomBytes(6).toString('hex');
  const spec: AgentInstanceSpec = {
    kind,
    postgresVersion: '16',
    databaseName: `spx_te_${suffix}`,
    roleName: `spx_te_${suffix}`,
    password: randomBytes(24).toString('base64url'),
    cpuLimit: 1,
    memoryLimitMb: 512,
    maxConnections: 20,
  };
  const session = (mode: 'read' | 'write' = 'write'): EditorSession => ({
    mode,
    timeoutMs: 60000,
    maxRows: 10000,
    maxBytes: 5 * 1024 ** 2,
    queryId: randomUUID(),
    database: spec.databaseName,
    role: spec.roleName,
    password: spec.password,
  });
  const sql = async (text: string) => {
    const response = await query.run(id, { ...session(), sql: text });
    if (response.status !== 'ok') throw new Error(`Fixture SQL failed: ${response.error?.code}`);
    return response;
  };
  beforeAll(async () => {
    const env = validateEnv({
      ...(existsSync('.env') ? parseEnv(readFileSync('.env', 'utf8')) : {}),
      ...process.env,
      NODE_ENV: 'test',
    });
    const module = await Test.createTestingModule({
      imports: [AgentConfigModule.forRoot(env), InstancesModule, QueryModule],
    }).compile();
    instances = module.get(InstancesService);
    query = module.get(QueryService);
    await instances.ensure(id, spec);
    await sql(
      `CREATE TYPE mood AS ENUM ('calm','busy'); CREATE TABLE editor (id integer PRIMARY KEY,value text,amount numeric(40,15),at timestamptz,j jsonb,a bigint[],m mood,b bytea,u uuid,flag boolean,d date); INSERT INTO editor(id,value) VALUES(1,'one'),(2,'two'),(3,NULL); CREATE TABLE no_key(v text)`,
    );
  }, 300000);
  afterAll(async () => {
    await instances?.remove(id).catch(() => undefined);
  });
  it('makes profile fixtures visible to the tenant without weakening catalog privilege filtering', async () => {
    const b = await instances.backendOf(id);
    await withClient(
      { port: b.port, password: b.adminPassword, database: b.databaseName },
      async (c) => {
        await c.query('CREATE TABLE profile_admin_only(id integer PRIMARY KEY)');
        await seedProfileTables(
          c,
          spec.roleName,
          'CREATE TABLE profile_visible(id integer PRIMARY KEY); INSERT INTO profile_visible VALUES(1)',
        );
      },
    );
    await expect(
      query.structured(id, session('read'), (ctx) =>
        page(ctx, { schema: 'public', table: 'profile_admin_only' }),
      ),
    ).rejects.toThrow('Table not found');
    const result = await query.structured(id, session('read'), (ctx) =>
      page(ctx, { schema: 'public', table: 'profile_visible' }),
    );
    expect(result.rows[0]?.key.id).toBe('1');
    await sql('DROP TABLE profile_visible');
  });
  it('bootstraps the first page in one read snapshot without repeating the catalog query', async () => {
    let reads = 0;
    const result = await query.structured(id, session('read'), (ctx) => {
      const read = ctx.read;
      ctx.read = (...args) => {
        reads++;
        return read(...args);
      };
      return bootstrap(ctx);
    });
    expect(result.tables.some((t) => t.name === 'profile_admin_only')).toBe(false);
    expect(result.firstPage?.table.name).toBe(result.tables[0]?.name);
    expect(result.firstPage?.rows[0]?.key.id).toBe('1');
    expect(reads).toBe(2);
  });
  it('round-trips exact text types, composite keys, NULL, empty strings and value injection', async () => {
    const values = {
      id: '4',
      value: "'; DROP TABLE editor; --",
      amount: '1234567890123456789012345.123456789012345',
      at: '2026-11-18T12:00:00+05:30',
      j: '{"large":1234567890123456789012345}',
      a: '{9223372036854775807,-3}',
      m: 'busy',
      b: '\\x0011ffee',
      u: randomUUID(),
      flag: 'true',
      d: '2026-11-18',
    };
    await query.structured(id, session(), (ctx) =>
      apply(ctx, { schema: 'public', table: 'editor', operations: [{ kind: 'insert', values }] }),
    );
    const data = await query.structured(id, session('read'), (ctx) =>
      page(ctx, {
        schema: 'public',
        table: 'editor',
        filters: [{ column: 'id', operator: 'eq', value: '4' }],
      }),
    );
    expect(data.rows[0]?.values).toMatchObject({
      amount: values.amount,
      a: values.a,
      value: values.value,
      b: values.b,
      m: 'busy',
      at: '2026-11-18 06:30:00+00',
    });
    await sql('CREATE TABLE composite (a integer,b text,v text,PRIMARY KEY(a,b))');
    const inserted = await query.structured(id, session(), (ctx) =>
      apply(ctx, {
        schema: 'public',
        table: 'composite',
        operations: [{ kind: 'insert', values: { a: '1', b: '', v: null } }],
      }),
    );
    expect(inserted.results[0]?.row?.key).toEqual({ a: '1', b: '' });
  });
  it('paginates nullable sort with PK tie breakers and does not edit tables without a PK', async () => {
    let cursor: Record<string, string | null> | null = null;
    const seen: string[] = [];
    do {
      const result = await query.structured(id, session('read'), (ctx) =>
        page(ctx, {
          schema: 'public',
          table: 'editor',
          limit: 1,
          sort: { column: 'value', direction: 'asc' },
          ...(cursor ? { cursor } : {}),
        }),
      );
      seen.push(...result.rows.map((row) => row.key.id!));
      cursor = result.nextCursor;
    } while (cursor);
    expect(new Set(seen).size).toBe(4);
    expect(seen.at(-1)).toBe('3');
    await expect(
      query.structured(id, session(), (ctx) =>
        apply(ctx, {
          schema: 'public',
          table: 'no_key',
          operations: [{ kind: 'insert', values: { v: 'x' } }],
        }),
      ),
    ).rejects.toThrow('primary key');
  });
  it('rolls back earlier changes on optimistic conflict and permits explicit overwrite', async () => {
    const first = await query.structured(id, session('read'), (ctx) =>
      page(ctx, {
        schema: 'public',
        table: 'editor',
        filters: [{ column: 'id', operator: 'eq', value: '1' }],
      }),
    );
    const row = first.rows[0]!;
    await sql("UPDATE editor SET value='changed elsewhere' WHERE id=1");
    await expect(
      query.structured(id, session(), (ctx) =>
        apply(ctx, {
          schema: 'public',
          table: 'editor',
          operations: [
            { kind: 'insert', values: { id: '99' } },
            { kind: 'update', key: row.key, version: row.version, values: { value: 'stale' } },
          ],
        }),
      ),
    ).rejects.toThrow('Row changed');
    expect((await sql('SELECT count(*)::int FROM editor WHERE id=99')).statements[0]?.rows).toEqual(
      [[0]],
    );
    await query.structured(id, session(), (ctx) =>
      apply(ctx, {
        schema: 'public',
        table: 'editor',
        operations: [
          {
            kind: 'update',
            key: row.key,
            version: row.version,
            overwrite: true,
            values: { value: '' },
          },
        ],
      }),
    );
  });
  it('validates imports, dry-runs constraints, upserts and exports', async () => {
    const load = (csv: string, dry: boolean) =>
      query.structured(id, session(), (ctx) =>
        importRows(
          ctx,
          {
            schema: 'public',
            table: 'editor',
            format: 'csv',
            mapping: { id: 'id', value: 'value' },
            conflict: 'upsert',
            bytes: Buffer.byteLength(csv),
          },
          Readable.from([Buffer.from(csv)]),
          dry,
        ),
      );
    const bad = await load('id,value\r\ninvalid,no\r\n', false);
    expect(bad.valid).toBe(false);
    expect(bad.errors[0]?.column).toBe('id');
    const csv = 'id,value\r\n5,"hello\nworld"\r\n6,"a ""quote"""\r\n';
    expect((await load(csv, true)).valid).toBe(true);
    expect(
      (await sql('SELECT count(*)::int FROM editor WHERE id IN (5,6)')).statements[0]?.rows,
    ).toEqual([[0]]);
    expect((await load(csv, false)).applied).toBe(2);
    let text = '';
    await query.structured(id, session('read'), (ctx) =>
      exportRows(
        ctx,
        {
          schema: 'public',
          table: 'editor',
          format: 'csv',
          columns: ['id', 'value'],
          filters: [{ column: 'id', operator: 'gte', value: '5' }],
        },
        async (chunk) => {
          text += chunk;
        },
      ),
    );
    expect(text).toContain('"hello\nworld"');
    expect(text).toContain('"a ""quote"""');
  });
  it('previews, applies, checks typed drops and reads the relationship graph', async () => {
    const operations = [
      {
        kind: 'addColumn' as const,
        schema: 'public',
        table: 'editor',
        definition: { name: 'extra', type: 'text' },
      },
    ];
    const plan = await query.structured(id, session('read'), (ctx) =>
      structurePlan(ctx, { operations }),
    );
    await sql(
      "INSERT INTO editor(id,value) VALUES(98,'data change after preview'); ANALYZE editor",
    );
    await query.structured(id, session(), (ctx) =>
      applyStructure(ctx, { operations, previewHash: plan.hash }),
    );
    const drop = [
      { kind: 'dropColumn' as const, schema: 'public', table: 'editor', column: 'extra' },
    ];
    const preview = await query.structured(id, session('read'), (ctx) =>
      structurePlan(ctx, { operations: drop }),
    );
    await expect(
      query.structured(id, session(), (ctx) =>
        applyStructure(ctx, { operations: drop, previewHash: preview.hash }),
      ),
    ).rejects.toThrow('Type each');
    await query.structured(id, session(), (ctx) =>
      applyStructure(ctx, {
        operations: drop,
        previewHash: preview.hash,
        confirmations: ['extra'],
      }),
    );
    expect(
      (await query.structured(id, session('read'), graph)).tables.some(
        (table) => table.name === 'editor',
      ),
    ).toBe(true);
  });

  it('detects an invalid concurrent index and repairs its catalog definition atomically', async () => {
    await sql(
      "CREATE TABLE invalid_demo(id integer PRIMARY KEY,v text); INSERT INTO invalid_demo VALUES(1,'same'),(2,'same')",
    );
    await expect(
      query.structured(
        id,
        session(),
        async (ctx) => {
          await ctx.client.query(
            'CREATE UNIQUE INDEX CONCURRENTLY invalid_demo_v ON invalid_demo(v)',
          );
        },
        false,
      ),
    ).rejects.toMatchObject({ code: '23505' });
    const details = await query.structured(id, session('read'), graph);
    expect(details.indexes.find((index) => index.name === 'invalid_demo_v')).toMatchObject({
      valid: false,
      unique: true,
    });
    const operations: EditorStructureOperation[] = [
      { kind: 'rebuildIndex', schema: 'public', table: 'invalid_demo', name: 'invalid_demo_v' },
    ];
    const plan = await query.structured(id, session('read'), (ctx) =>
      structurePlan(ctx, { operations }),
    );
    expect(plan.transactional).toBe(true);
    expect(plan.sql[0]).toContain('DROP INDEX');
    await expect(
      query.structured(id, session(), (ctx) =>
        applyStructure(ctx, { operations, previewHash: plan.hash }),
      ),
    ).rejects.toMatchObject({ code: '23505' });
    expect(
      (await query.structured(id, session('read'), graph)).indexes.find(
        (index) => index.name === 'invalid_demo_v',
      )?.valid,
    ).toBe(false);
    await sql('DELETE FROM invalid_demo WHERE id=2');
    await query.structured(id, session(), (ctx) =>
      applyStructure(ctx, { operations, previewHash: plan.hash }),
    );
    expect(
      (await query.structured(id, session('read'), graph)).indexes.find(
        (index) => index.name === 'invalid_demo_v',
      )?.valid,
    ).toBe(true);
    await expect(
      query.structured(id, session('read'), (ctx) => structurePlan(ctx, { operations })),
    ).rejects.toThrow('invalid index');
    await sql('DROP TABLE invalid_demo');
  });
  it('supports every structure operation, warnings, concurrent indexes and typed table drops', async () => {
    const change = async (operations: EditorStructureOperation[], confirmations: string[] = []) => {
      const plan = await query.structured(id, session('read'), (ctx) =>
        structurePlan(ctx, { operations }),
      );
      await query.structured(
        id,
        session(),
        (ctx) => applyStructure(ctx, { operations, previewHash: plan.hash, confirmations }),
        plan.transactional,
      );
      return plan;
    };
    await change([
      {
        kind: 'createTable',
        schema: 'public',
        table: 'ddl_parent',
        definition: { name: 'id', type: 'integer', nullable: false },
      },
      {
        kind: 'addPrimaryKey',
        schema: 'public',
        table: 'ddl_parent',
        name: 'ddl_parent_pk',
        columns: ['id'],
      },
    ]);
    await change([
      {
        kind: 'addColumn',
        schema: 'public',
        table: 'ddl_parent',
        definition: {
          name: 'label',
          type: 'text',
          default: { kind: 'literal', value: "a quote ' is data" },
        },
      },
    ]);
    await query.structured(id, session(), (ctx) =>
      apply(ctx, {
        schema: 'public',
        table: 'ddl_parent',
        operations: [{ kind: 'insert', values: { id: '1' } }],
      }),
    );
    expect(
      (
        await change([
          {
            kind: 'alterColumn',
            schema: 'public',
            table: 'ddl_parent',
            column: 'label',
            type: 'varchar(200)',
            nullable: false,
            default: { kind: 'none' },
          },
        ])
      ).warnings.join(' '),
    ).toContain('rewrite');
    await change([
      {
        kind: 'renameColumn',
        schema: 'public',
        table: 'ddl_parent',
        column: 'label',
        name: 'title',
      },
    ]);
    await change([
      {
        kind: 'addUnique',
        schema: 'public',
        table: 'ddl_parent',
        name: 'ddl_title_unique',
        columns: ['title'],
      },
    ]);
    await change([
      {
        kind: 'createTable',
        schema: 'public',
        table: 'ddl_child',
        definition: { name: 'id', type: 'integer', nullable: false },
      },
      {
        kind: 'addColumn',
        schema: 'public',
        table: 'ddl_child',
        definition: { name: 'parent_id', type: 'integer' },
      },
      {
        kind: 'addPrimaryKey',
        schema: 'public',
        table: 'ddl_child',
        name: 'ddl_child_pk',
        columns: ['id'],
      },
      {
        kind: 'addForeignKey',
        schema: 'public',
        table: 'ddl_child',
        name: 'ddl_parent_fk',
        columns: ['parent_id'],
        reference: { schema: 'public', table: 'ddl_parent', columns: ['id'] },
      },
    ]);
    for (const method of ['btree', 'hash'] as const)
      await change([
        {
          kind: 'createIndex',
          schema: 'public',
          table: 'ddl_parent',
          name: `ddl_${method}_idx`,
          columns: ['id'],
          method,
        },
      ]);
    await change([
      {
        kind: 'addColumn',
        schema: 'public',
        table: 'ddl_parent',
        definition: { name: 'payload', type: 'jsonb' },
      },
    ]);
    await change([
      {
        kind: 'createIndex',
        schema: 'public',
        table: 'ddl_parent',
        name: 'ddl_gin_idx',
        columns: ['payload'],
        method: 'gin',
      },
    ]);
    const concurrent = await change([
      {
        kind: 'createIndex',
        schema: 'public',
        table: 'ddl_parent',
        name: 'ddl_concurrent_idx',
        columns: ['id'],
        method: 'btree',
        concurrently: true,
      },
    ]);
    expect(concurrent.transactional).toBe(false);
    expect(concurrent.warnings.join(' ')).toContain('outside a transaction');
    await change([
      { kind: 'dropIndex', schema: 'public', table: 'ddl_parent', name: 'ddl_hash_idx' },
    ]);
    await change([
      { kind: 'dropConstraint', schema: 'public', table: 'ddl_child', name: 'ddl_parent_fk' },
    ]);
    await change([{ kind: 'enableRLS', schema: 'public', table: 'ddl_parent', enabled: true }]);
    expect(
      (await query.structured(id, session('read'), graph)).tables.find(
        (table) => table.name === 'ddl_parent',
      )?.rls,
    ).toBe(true);
    await change([{ kind: 'enableRLS', schema: 'public', table: 'ddl_parent', enabled: false }]);
    await change([
      { kind: 'renameTable', schema: 'public', table: 'ddl_parent', name: 'ddl_renamed' },
    ]);
    await change([{ kind: 'dropTable', schema: 'public', table: 'ddl_child' }], ['ddl_child']);
    await change([{ kind: 'dropTable', schema: 'public', table: 'ddl_renamed' }], ['ddl_renamed']);
    await expect(
      query.structured(id, session('read'), (ctx) =>
        structurePlan(ctx, {
          operations: [
            { kind: 'dropTable', schema: 'public', table: 'editor', concurrently: true },
          ],
        }),
      ),
    ).rejects.toThrow('Only CREATE INDEX');
  });
  it('quotes existing hostile identifiers, rejects identifier injection, and rolls back a failed DDL batch', async () => {
    await sql(
      'CREATE TABLE "odd""table" (id integer PRIMARY KEY,"value""column" text); CREATE TABLE ddl_atomic(id integer PRIMARY KEY,v integer); INSERT INTO ddl_atomic VALUES(1,7),(2,7)',
    );
    await query.structured(id, session(), (ctx) =>
      apply(ctx, {
        schema: 'public',
        table: 'odd"table',
        operations: [
          { kind: 'insert', values: { id: '1', 'value"column': "x'; DROP TABLE editor; --" } },
        ],
      }),
    );
    const read = await query.structured(id, session('read'), (ctx) =>
      page(ctx, { schema: 'public', table: 'odd"table' }),
    );
    expect(read.rows[0]?.values['value"column']).toContain('DROP TABLE');
    await expect(
      query.structured(id, session('read'), (ctx) =>
        page(ctx, { schema: 'public', table: 'editor; DROP TABLE editor' }),
      ),
    ).rejects.toThrow('Table not found');
    await expect(
      query.structured(id, session('read'), (ctx) =>
        page(ctx, { schema: 'public', table: 'editor', columns: ['value; DROP TABLE editor'] }),
      ),
    ).rejects.toThrow('Column does not exist');
    expect(
      (
        await query.structured(id, session('read'), (ctx) =>
          page(ctx, {
            schema: 'public',
            table: 'editor',
            filters: [{ column: 'value', operator: 'eq', value: "x' OR 1=1 --" }],
          }),
        )
      ).rows,
    ).toHaveLength(0);
    const operations: EditorStructureOperation[] = [
      {
        kind: 'addColumn',
        schema: 'public',
        table: 'ddl_atomic',
        definition: { name: 'should_rollback', type: 'text' },
      },
      {
        kind: 'addUnique',
        schema: 'public',
        table: 'ddl_atomic',
        name: 'fails_duplicates',
        columns: ['v'],
      },
    ];
    const plan = await query.structured(id, session('read'), (ctx) =>
      structurePlan(ctx, { operations }),
    );
    await expect(
      query.structured(id, session(), (ctx) =>
        applyStructure(ctx, { operations, previewHash: plan.hash }),
      ),
    ).rejects.toMatchObject({ code: '23505' });
    expect(
      (
        await query.structured(id, session('read'), (ctx) =>
          page(ctx, { schema: 'public', table: 'ddl_atomic' }),
        )
      ).table.columns.map((column) => column.name),
    ).not.toContain('should_rollback');
  });
  it('returns the first 100 row errors, preserves quoted NULL markers and lossless JSONL, and atomically rejects duplicate imports', async () => {
    await sql(
      'CREATE TABLE import_fidelity(id integer PRIMARY KEY,v text,n numeric(40,15),j jsonb)',
    );
    const load = async (
      text: string,
      format: 'csv' | 'jsonl',
      mapping: Record<string, string>,
      conflict: 'insert' | 'skip' | 'upsert' = 'insert',
    ) =>
      query.structured(id, session(), (ctx) =>
        importRows(
          ctx,
          {
            schema: 'public',
            table: 'import_fidelity',
            format,
            mapping,
            conflict,
            nullMarker: '\\N',
            bytes: Buffer.byteLength(text),
          },
          Readable.from([Buffer.from(text)]),
          false,
        ),
      );
    const bad = 'id,v\n' + Array.from({ length: 120 }, () => 'bad,no').join('\n');
    const invalid = await load(bad, 'csv', { id: 'id', v: 'v' });
    expect(invalid.errors).toHaveLength(100);
    expect(invalid.errorCount).toBe(120);
    await load('id,v\n1,"\\N"\n2,\\N\n3,""\n', 'csv', { id: 'id', v: 'v' });
    await load(
      '{"id":4,"v":"json","n":1234567890123456789012345.123456789012345,"j":{"large":98765432109876543210}}\n',
      'jsonl',
      { id: 'id', v: 'v', n: 'n', j: 'j' },
    );
    const data = await query.structured(id, session('read'), (ctx) =>
      page(ctx, { schema: 'public', table: 'import_fidelity' }),
    );
    expect(data.rows.map((row) => row.values.v)).toEqual(['\\N', null, '', 'json']);
    expect(data.rows[3]?.values.n).toBe('1234567890123456789012345.123456789012345');
    expect(data.rows[3]?.values.j).toContain('98765432109876543210');
    const failed = await load('id,v\n5,new\n1,duplicate\n', 'csv', { id: 'id', v: 'v' });
    expect(failed.valid).toBe(false);
    expect(
      (await sql('SELECT count(*)::int FROM import_fidelity WHERE id=5')).statements[0]?.rows,
    ).toEqual([[0]]);
    expect((await load('id,v\n1,skip\n6,new\n', 'csv', { id: 'id', v: 'v' }, 'skip')).applied).toBe(
      1,
    );
  });

  it('supports every filter operator, selected columns and composite-key paging', async () => {
    await sql(
      "CREATE TABLE filter_fixture(id integer PRIMARY KEY,v text); INSERT INTO filter_fixture VALUES(1,'Alpha'),(2,'alpha'),(3,'Beta'),(4,NULL)",
    );
    const cases = [
      ['eq', '1', ['1']],
      ['neq', '1', ['2', '3', '4']],
      ['gt', '2', ['3', '4']],
      ['gte', '2', ['2', '3', '4']],
      ['lt', '3', ['1', '2']],
      ['lte', '3', ['1', '2', '3']],
    ] as const;
    for (const [operator, value, expected] of cases) {
      const result = await query.structured(id, session('read'), (ctx) =>
        page(ctx, {
          schema: 'public',
          table: 'filter_fixture',
          columns: ['v'],
          filters: [{ column: 'id', operator, value }],
        }),
      );
      expect(result.rows.map((row) => row.key.id)).toEqual(expected);
      expect(Object.keys(result.rows[0]!.values)).toEqual(['v']);
    }
    for (const [operator, value, expected] of [
      ['like', 'A%', ['1']],
      ['ilike', 'a%', ['1', '2']],
    ] as const) {
      expect(
        (
          await query.structured(id, session('read'), (ctx) =>
            page(ctx, {
              schema: 'public',
              table: 'filter_fixture',
              filters: [{ column: 'v', operator, value }],
            }),
          )
        ).rows.map((row) => row.key.id),
      ).toEqual(expected);
    }
    expect(
      (
        await query.structured(id, session('read'), (ctx) =>
          page(ctx, {
            schema: 'public',
            table: 'filter_fixture',
            filters: [{ column: 'id', operator: 'in', values: ['1', '3'] }],
          }),
        )
      ).rows.map((row) => row.key.id),
    ).toEqual(['1', '3']);
    expect(
      (
        await query.structured(id, session('read'), (ctx) =>
          page(ctx, {
            schema: 'public',
            table: 'filter_fixture',
            filters: [{ column: 'v', operator: 'is null' }],
          }),
        )
      ).rows.map((row) => row.key.id),
    ).toEqual(['4']);
    expect(
      (
        await query.structured(id, session('read'), (ctx) =>
          page(ctx, {
            schema: 'public',
            table: 'filter_fixture',
            filters: [{ column: 'v', operator: 'is not null' }],
          }),
        )
      ).rows,
    ).toHaveLength(3);
    expect(
      (
        await query.structured(id, session('read'), (ctx) =>
          page(ctx, { schema: 'public', table: 'no_key' }),
        )
      ).readOnly,
    ).toBe(true);
    await sql("INSERT INTO composite VALUES(1,'next','x'),(2,'','y')");
    let cursor: Record<string, string | null> | null = null;
    const keys: unknown[] = [];
    do {
      const result = await query.structured(id, session('read'), (ctx) =>
        page(ctx, {
          schema: 'public',
          table: 'composite',
          limit: 1,
          columns: ['v'],
          ...(cursor ? { cursor } : {}),
        }),
      );
      keys.push(result.rows[0]!.key);
      cursor = result.nextCursor;
    } while (cursor);
    expect(keys).toEqual([
      { a: '1', b: '' },
      { a: '1', b: 'next' },
      { a: '2', b: '' },
    ]);
  });

  it('upserts BY DEFAULT identity keys while protecting existing and ALWAYS identity fields', async () => {
    await sql(
      "CREATE TABLE identity_import(id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,v text); INSERT INTO identity_import(v) VALUES('one'); CREATE TABLE identity_always(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,v text)",
    );
    const load = (text: string, format: 'csv' | 'jsonl') =>
      query.structured(id, session(), (ctx) =>
        importRows(
          ctx,
          {
            schema: 'public',
            table: 'identity_import',
            format,
            mapping: { id: 'id', v: 'v' },
            conflict: 'upsert',
            bytes: Buffer.byteLength(text),
          },
          Readable.from([Buffer.from(text)]),
          false,
        ),
      );
    expect((await load('id,v\n1,updated\n', 'csv')).applied).toBe(1);
    const mixed = await load('{"id":1,"v":"again"}\n{"v":"uses default"}\n', 'jsonl');
    expect(mixed.valid).toBe(true);
    expect(mixed.applied).toBe(2);
    const data = await query.structured(id, session('read'), (ctx) =>
      page(ctx, { schema: 'public', table: 'identity_import' }),
    );
    expect(data.rows.map((row) => row.key.id)).toEqual(['1', '2']);
    expect(data.rows[0]?.values.v).toBe('again');
    const row = data.rows[0]!;
    await expect(
      query.structured(id, session(), (ctx) =>
        apply(ctx, {
          schema: 'public',
          table: 'identity_import',
          operations: [{ kind: 'update', key: row.key, version: row.version, values: { id: '5' } }],
        }),
      ),
    ).rejects.toThrow('read-only');
    await query.structured(id, session(), (ctx) =>
      apply(ctx, {
        schema: 'public',
        table: 'identity_import',
        operations: [{ kind: 'insert', values: { id: '100', v: 'explicit permitted' } }],
      }),
    );
    await expect(
      query.structured(id, session(), (ctx) =>
        apply(ctx, {
          schema: 'public',
          table: 'identity_always',
          operations: [{ kind: 'insert', values: { id: '100', v: 'not permitted' } }],
        }),
      ),
    ).rejects.toThrow('read-only');
  });

  it('bounds large cells in SQL before returning them to the grid or export client', async () => {
    await sql(
      "CREATE TABLE capped_cells(id integer PRIMARY KEY,v text); INSERT INTO capped_cells VALUES(1,repeat('x',65537))",
    );
    const data = await query.structured(id, session('read'), (ctx) =>
      page(ctx, { schema: 'public', table: 'capped_cells' }),
    );
    expect(data.rows[0]?.clipped).toContain('v');
    expect(data.rows[0]?.values.v?.length).toBe(512);
    await expect(
      query.structured(id, session('read'), (ctx) =>
        exportRows(
          ctx,
          { schema: 'public', table: 'capped_cells', format: 'jsonl' },
          async () => undefined,
        ),
      ),
    ).rejects.toThrow('64 KiB');
  });

  it('rolls writes back when serialized response overhead exceeds the byte budget', async () => {
    await sql('CREATE TABLE response_cap(id integer PRIMARY KEY)');
    await expect(
      query.structured(id, { ...session(), maxBytes: 1024 }, async (ctx) => {
        await ctx.client.query('INSERT INTO response_cap VALUES(1)');
        return { values: { large_field: 'x'.repeat(1024) } };
      }),
    ).rejects.toThrow('response exceeds the byte cap');
    expect((await sql('SELECT count(*)::int FROM response_cap')).statements[0]?.rows).toEqual([
      [0],
    ]);
  });
  it('honors the actual PostgreSQL quota read-only setting', async () => {
    const quota = new QuotaAgentService(instances);
    await quota.enforce(id, true);
    try {
      expect(
        (
          await query.structured(id, session('read'), (ctx) =>
            page(ctx, { schema: 'public', table: 'editor' }),
          )
        ).rows.length,
      ).toBeGreaterThan(0);
      await expect(
        query.structured(id, session(), (ctx) =>
          apply(ctx, {
            schema: 'public',
            table: 'editor',
            operations: [{ kind: 'insert', values: { id: '999' } }],
          }),
        ),
      ).rejects.toThrow('42501');
    } finally {
      await quota.enforce(id, false);
    }
  });

  (process.env.RUN_TABLE_BENCHMARK === '1' ? it : it.skip)(
    'measures one million rows, 5000 atomic changes and streaming 500000-row COPY',
    async () => {
      await sql(
        "CREATE TABLE million_rows(id integer PRIMARY KEY,label text,n numeric); INSERT INTO million_rows SELECT i,'item-'||i::text,i::numeric/1000 FROM generate_series(1,1000000) i; ANALYZE million_rows; CREATE TABLE bulk_rows(id integer PRIMARY KEY,v text); CREATE TABLE large_import(id integer PRIMARY KEY,v text)",
      );
      const measure = async <T>(work: () => Promise<T>) => {
        const start = performance.now();
        const value = await work();
        return { value, ms: Math.round(performance.now() - start) };
      };
      const first = await measure(() =>
        query.structured(id, session('read'), (ctx) =>
          page(ctx, { schema: 'public', table: 'million_rows', limit: 100 }),
        ),
      );
      const filtered = await measure(() =>
        query.structured(id, session('read'), (ctx) =>
          page(ctx, {
            schema: 'public',
            table: 'million_rows',
            limit: 100,
            filters: [{ column: 'id', operator: 'gte', value: '900000' }],
          }),
        ),
      );
      expect(first.value.estimatedRows).toBe(1000000);
      expect(filtered.value.rows[0]?.key.id).toBe('900000');
      const changes = Array.from({ length: 5000 }, (_, index) => ({
        kind: 'insert' as const,
        values: { id: String(index + 1), v: 'bulk' },
      }));
      const bulk = await measure(() =>
        query.structured(id, session(), (ctx) =>
          apply(ctx, { schema: 'public', table: 'bulk_rows', operations: changes }),
        ),
      );
      expect(bulk.value.count).toBe(5000);
      const failed = Array.from({ length: 5000 }, (_, index) => ({
        kind: 'insert' as const,
        values: { id: String(index === 4999 ? 1 : 5001 + index), v: 'must rollback' },
      }));
      await expect(
        query.structured(id, session(), (ctx) =>
          apply(ctx, { schema: 'public', table: 'bulk_rows', operations: failed }),
        ),
      ).rejects.toThrow('Change 5000 failed');
      expect((await sql('SELECT count(*)::int FROM bulk_rows')).statements[0]?.rows).toEqual([
        [5000],
      ]);
      const payload = 'x'.repeat(48);
      let bytes = 5;
      for (let row = 1; row <= 500000; row++) bytes += String(row).length + 50;
      async function* source() {
        yield Buffer.from('id,v\n');
        for (let row = 1; row <= 500000;) {
          let chunk = '';
          for (let index = 0; index < 1000 && row <= 500000; index++, row++)
            chunk += `${row},${payload}\n`;
          yield Buffer.from(chunk);
        }
      }
      const rss: number[] = [];
      global.gc?.();
      const baseline = process.memoryUsage().rss;
      const timer = setInterval(() => rss.push(process.memoryUsage().rss), 250);
      let imported: { value: Awaited<ReturnType<typeof importRows>>; ms: number };
      try {
        imported = await measure(() =>
          query.structured(id, session(), (ctx) =>
            importRows(
              ctx,
              {
                schema: 'public',
                table: 'large_import',
                format: 'csv',
                mapping: { id: 'id', v: 'v' },
                conflict: 'insert',
                bytes,
              },
              source(),
              false,
            ),
          ),
        );
      } finally {
        clearInterval(timer);
        rss.push(process.memoryUsage().rss);
      }
      expect(imported.value.valid).toBe(true);
      expect(imported.value.applied).toBe(500000);
      expect((await sql('SELECT count(*)::int FROM large_import')).statements[0]?.rows).toEqual([
        [500000],
      ]);
      const mib = (value: number) => Math.round((value / 1024 ** 2) * 100) / 100;
      const metrics = {
        tier: kind,
        millionRows: 1000000,
        firstPageMs: first.ms,
        filterMs: filtered.ms,
        bulkChanges: 5000,
        bulkMs: bulk.ms,
        failedBulkRemainingRows: 5000,
        importRows: 500000,
        importBytes: bytes,
        importMs: imported.ms,
        importMiBPerSecond: Math.round((bytes / 1024 ** 2 / (imported.ms / 1000)) * 100) / 100,
        rssBaselineMiB: mib(baseline),
        rssPeakMiB: mib(Math.max(baseline, ...rss)),
        rssSamplesMiB: rss.map(mib),
      };
      writeFileSync(
        join(tmpdir(), `spernix-table-editor-agent-metrics-${kind}.json`),
        JSON.stringify(metrics, null, 2),
        'utf8',
      );
      console.log('Table Editor performance', JSON.stringify(metrics));
    },
    300000,
  );
});
