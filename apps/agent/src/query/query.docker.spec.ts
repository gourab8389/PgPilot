/**
 * Docker integration tests for the query runtime: real Postgres, real roles.
 *   RUN_DOCKER_TESTS=1 pnpm --filter @pg-pilot/agent test:docker query
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { Test } from '@nestjs/testing';
import type { AgentInstanceSpec, AgentQueryRequest, AgentQueryResponse } from '@pg-pilot/types';
import { AgentError } from '../common/agent-error';
import { AgentConfigModule } from '../config/config.module';
import { validateEnv } from '../config/env';
import { InstancesModule } from '../instances/instances.module';
import { InstancesService } from '../instances/instances.service';
import { QueryModule } from './query.module';
import { QueryService } from './query.service';

const describeDocker = process.env.RUN_DOCKER_TESTS === '1' ? describe : describe.skip;

interface Project {
  id: string;
  spec: AgentInstanceSpec;
}

function newProject(): Project {
  const suffix = randomBytes(6).toString('hex');
  return {
    id: randomUUID(),
    spec: {
      kind: 'SHARED_DATABASE',
      postgresVersion: '16',
      databaseName: `spx_q_${suffix}`,
      roleName: `spx_qr_${suffix}`,
      password: randomBytes(24).toString('base64url'),
      cpuLimit: 0.5,
      memoryLimitMb: 512,
      maxConnections: 20,
    },
  };
}

describeDocker('query runtime against real Postgres', () => {
  let instances: InstancesService;
  let query: QueryService;
  let a: Project;
  let b: Project;
  let dedicated: Project;

  const run = (
    project: Project,
    sql: string,
    extra: Partial<AgentQueryRequest> = {},
  ): Promise<AgentQueryResponse> =>
    query.run(project.id, {
      sql,
      mode: 'write',
      timeoutMs: 10_000,
      maxRows: 1000,
      maxBytes: 5 * 1024 * 1024,
      queryId: randomUUID(),
      database: project.spec.databaseName,
      role: project.spec.roleName,
      password: project.spec.password,
      ...extra,
    });
  const read = (project: Project, sql: string, extra: Partial<AgentQueryRequest> = {}) =>
    run(project, sql, { mode: 'read', ...extra });

  const creds = (project: Project) => ({
    database: project.spec.databaseName,
    role: project.spec.roleName,
    password: project.spec.password,
  });

  beforeAll(async () => {
    const fromFile = existsSync('.env') ? parseEnv(readFileSync('.env', 'utf8')) : {};
    const env = validateEnv({ ...fromFile, ...process.env, NODE_ENV: 'test' });
    const moduleRef = await Test.createTestingModule({
      imports: [AgentConfigModule.forRoot(env), InstancesModule, QueryModule],
    }).compile();
    instances = moduleRef.get(InstancesService);
    query = moduleRef.get(QueryService);
    a = newProject();
    b = newProject();
    await instances.ensure(a.id, a.spec);
    await instances.ensure(b.id, b.spec);
    dedicated = newProject();
    dedicated.spec = {
      ...dedicated.spec,
      kind: 'DEDICATED_CONTAINER',
      cpuLimit: 1,
      memoryLimitMb: 512,
      maxConnections: 10,
    };
    await instances.ensure(dedicated.id, dedicated.spec);
  }, 300_000);

  afterAll(async () => {
    for (const project of [a, b, dedicated])
      await instances.remove(project.id).catch(() => undefined);
  });

  it.each(['shared', 'dedicated'] as const)(
    'the project role cannot change its own password or attributes (%s tier)',
    async (tier) => {
      const project = tier === 'shared' ? a : dedicated;
      const role = project.spec.roleName;
      for (const sql of [
        `ALTER ROLE ${role} PASSWORD 'hunter2-hunter2-hunter2'`,
        `ALTER USER ${role} WITH SUPERUSER`,
        `ALTER ROLE ${role} CREATEROLE CREATEDB REPLICATION BYPASSRLS`,
        `ALTER ROLE ${role} CONNECTION LIMIT 5000`,
        `ALTER ROLE ${role} NOLOGIN`,
        `ALTER ROLE ${role} VALID UNTIL '2000-01-01'`,
      ]) {
        const result = await run(project, sql);
        expect(result.status).toBe('error');
        expect(result.error?.code).toBe('42501');
      }
      // Normal work is unaffected, and what the user creates belongs to the owner role.
      const work = await run(
        project,
        "CREATE TABLE guard_t (id serial PRIMARY KEY, v text); INSERT INTO guard_t (v) VALUES ('x'); UPDATE guard_t SET v = 'y'; CREATE VIEW guard_v AS SELECT * FROM guard_t; CREATE EXTENSION IF NOT EXISTS pgcrypto",
      );
      expect(work.status).toBe('ok');
      const owner = await read(
        project,
        "SELECT tableowner, current_user, session_user FROM pg_tables WHERE tablename = 'guard_t'",
      );
      expect(owner.statements[0]?.rows).toEqual([[`${role}_o`, `${role}_o`, role]]);
      // The stored password still works: this very request logged in with it.
      expect(
        (await read(project, 'SELECT count(*)::int FROM guard_t')).statements[0]?.rows,
      ).toEqual([[1]]);
    },
  );

  it('read mode: Postgres itself refuses INSERT, CREATE and DROP', async () => {
    await run(a, 'CREATE TABLE ro_t (id int)');
    for (const sql of [
      'INSERT INTO ro_t VALUES (1)',
      'CREATE TABLE nope (id int)',
      'DROP TABLE ro_t',
    ]) {
      const result = await read(a, sql);
      expect(result.status).toBe('error');
      expect(result.error?.code).toBe('25006');
    }
    expect((await read(a, 'SELECT count(*)::int AS n FROM ro_t')).statements[0]?.rows).toEqual([
      [0],
    ]);
  });

  it('read mode cannot be switched to read-write or escaped by ending the transaction', async () => {
    const upgrade = await read(a, 'SET TRANSACTION READ WRITE; INSERT INTO ro_t VALUES (1)');
    expect(upgrade.status).toBe('error');
    const commit = await read(a, 'COMMIT; INSERT INTO ro_t VALUES (2)');
    expect(commit.status).toBe('error');
    expect(commit.error?.code).toBe('SPX01');
    const reset = await read(
      a,
      'COMMIT; SET default_transaction_read_only = off; INSERT INTO ro_t VALUES (3)',
    );
    expect(reset.status).toBe('error');
    // Several commands hidden in one string are still a single statement to the splitter.
    const hidden = await read(a, 'SELECT $q$;$q$; INSERT INTO ro_t VALUES (4)');
    expect(hidden.status).toBe('error');
    expect((await read(a, 'SELECT count(*)::int FROM ro_t')).statements[0]?.rows).toEqual([[0]]);
  });

  it('write mode commits on success and rolls back everything on error', async () => {
    const ok = await run(
      a,
      'CREATE TABLE w_t (id int primary key); INSERT INTO w_t VALUES (1), (2)',
    );
    expect(ok.status).toBe('ok');
    expect(ok.statements.map((s) => [s.command, s.rowCount])).toEqual([
      ['CREATE TABLE', null],
      ['INSERT', 2],
    ]);
    const failed = await run(a, 'INSERT INTO w_t VALUES (10); INSERT INTO w_t VALUES (1)');
    expect(failed.status).toBe('error');
    expect(failed.error?.code).toBe('23505');
    expect(failed.error?.statementIndex).toBe(1);
    expect((await read(a, 'SELECT count(*)::int FROM w_t')).statements[0]?.rows).toEqual([[2]]);
  });

  it('statement_timeout kills pg_sleep, even if the SQL resets the timeout', async () => {
    const started = Date.now();
    const slow = await read(a, 'SELECT pg_sleep(10)', { timeoutMs: 1000 });
    expect(slow.status).toBe('timeout');
    expect(Date.now() - started).toBeLessThan(5000);

    const sneaky = Date.now();
    const reset = await run(a, 'SET LOCAL statement_timeout = 0; SELECT pg_sleep(10)', {
      timeoutMs: 1000,
    });
    expect(reset.status).toBe('timeout');
    expect(Date.now() - sneaky).toBeLessThan(8000);
  });

  it('cancel stops a running query; another role cannot cancel it', async () => {
    const queryId = randomUUID();
    const running = read(a, 'SELECT pg_sleep(20)', { queryId, timeoutMs: 30_000 });
    await new Promise((resolve) => setTimeout(resolve, 800));

    // Project B asks to cancel A's query id with its own role: nothing matches.
    expect(await query.cancel(b.id, queryId, b.spec.roleName)).toEqual({ cancelled: false });
    // A's role on A's instance cancels it.
    expect(await query.cancel(a.id, queryId, a.spec.roleName)).toEqual({ cancelled: true });
    const result = await running;
    expect(result.status).toBe('cancelled');
  });

  it("cancelling with another project's role name does not touch the session", async () => {
    const queryId = randomUUID();
    const running = read(b, 'SELECT pg_sleep(2)', { queryId });
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(await query.cancel(a.id, queryId, a.spec.roleName)).toEqual({ cancelled: false });
    expect((await running).status).toBe('ok');
  });

  it('truncates by maxRows and by maxBytes', async () => {
    const rows = await read(a, 'SELECT g FROM generate_series(1, 200000) g', { maxRows: 100 });
    expect(rows.status).toBe('ok');
    expect(rows.truncated).toBe(true);
    expect(rows.statements[0]?.rows).toHaveLength(100);

    // Large enough that Postgres is still sending when the agent stops the statement.
    const huge = await read(a, 'SELECT g FROM generate_series(1, 5000000) g', { maxRows: 100 });
    expect(huge.status).toBe('ok');
    expect(huge.truncated).toBe(true);
    expect(huge.statements[0]?.rows).toHaveLength(100);
    expect(huge.statements[0]?.truncated).toBe(true);

    const bytes = await read(a, "SELECT repeat('x', 1000) FROM generate_series(1, 5000)", {
      maxBytes: 10_000,
      maxRows: 10_000,
    });
    expect(bytes.truncated).toBe(true);
    expect(bytes.statements[0]!.rows.length).toBeLessThan(15);
  });

  it('keeps writes that returned too many rows (write mode drains instead of cancelling)', async () => {
    await run(a, 'CREATE TABLE big_t AS SELECT g FROM generate_series(1, 500) g');
    const result = await run(a, 'DELETE FROM big_t RETURNING g', { maxRows: 10 });
    expect(result.status).toBe('ok');
    expect(result.statements[0]?.truncated).toBe(true);
    expect(result.statements[0]?.rowCount).toBe(500);
    expect((await read(a, 'SELECT count(*)::int FROM big_t')).statements[0]?.rows).toEqual([[0]]);
  });

  it('converts bigint, numeric, bytea, json, arrays and timestamps safely', async () => {
    const result = await read(
      a,
      `SELECT 9007199254740993::bigint AS big, 1.10::numeric AS num, '\\xdeadbeef'::bytea AS bin,
              '{"a":[1,2]}'::jsonb AS doc, ARRAY[1,2,3] AS ints, ARRAY['a b','c"d',NULL] AS texts,
              '2026-01-02 03:04:05+00'::timestamptz AS ts, true AS flag, 1.5::float8 AS f,
              NULL::text AS nothing, 'NaN'::float8 AS nan, ARRAY[9007199254740993]::bigint[] AS bigs,
              '{}'::int[] AS empty, decode(repeat('ab', 10000), 'hex') AS huge`,
    );
    const statement = result.statements[0]!;
    const row = Object.fromEntries(
      statement.columns.map((c, i) => [c.name, statement.rows[0]![i]]),
    );
    expect(row.big).toBe('9007199254740993');
    expect(row.num).toBe('1.10');
    expect(row.bin).toBe('\\xdeadbeef');
    expect(row.doc).toEqual({ a: [1, 2] });
    expect(row.ints).toEqual([1, 2, 3]);
    expect(row.texts).toEqual(['a b', 'c"d', null]);
    expect(String(row.ts)).toContain('2026-01-02 03:04:05');
    expect(row.flag).toBe(true);
    expect(row.f).toBe(1.5);
    expect(row.nothing).toBeNull();
    expect(row.nan).toBe('NaN');
    expect(row.bigs).toEqual(['9007199254740993']);
    expect(row.empty).toEqual([]);
    expect(String(row.huge)).toContain('bytes, showing 4096');
    expect(statement.columns.find((c) => c.name === 'texts')?.type).toBe('text[]');
    expect(statement.columns.find((c) => c.name === 'ts')?.type).toBe('timestamp with time zone');
  });

  it('names enum types (a domain result reports its base type, as Postgres sends it)', async () => {
    await run(
      a,
      "CREATE TYPE mood AS ENUM ('sad', 'happy'); CREATE DOMAIN posint AS int CHECK (VALUE > 0)",
    );
    const result = await read(a, "SELECT 'happy'::mood AS m, 5::posint AS p");
    expect(result.statements[0]?.columns.map((c) => c.type)).toEqual(['mood', 'integer']);
    expect(result.statements[0]?.rows).toEqual([['happy', 5]]);
  });

  it('multi-statement: one result each, stops at the first error with its position', async () => {
    const sql = 'SELECT 1 AS a;\nSELECT 2 AS b;\nSELECT nope FROM w_t';
    const result = await read(a, sql);
    expect(result.statements).toHaveLength(2);
    expect(result.status).toBe('error');
    expect(result.error?.statementIndex).toBe(2);
    expect(result.error?.code).toBe('42703');
    expect(sql.slice((result.error?.position ?? 1) - 1, (result.error?.position ?? 1) + 3)).toBe(
      'nope',
    );
  });

  it('returns notices and splits statements correctly around quotes and dollar quoting', async () => {
    const result = await run(
      a,
      "DO $$ BEGIN RAISE NOTICE 'hello; world'; END $$; SELECT 'a;b' AS s; -- trailing ; comment",
    );
    expect(result.status).toBe('ok');
    expect(result.statements).toHaveLength(2);
    expect(result.notices.map((n) => n.message)).toContain('hello; world');
    expect(result.statements[1]?.rows).toEqual([['a;b']]);
  });

  it('answers 429 when a project already has the maximum number of queries running', async () => {
    const sleepers = [1, 2, 3].map(() => read(a, 'SELECT pg_sleep(3)'));
    await new Promise((resolve) => setTimeout(resolve, 300));
    const rejected = await read(a, 'SELECT 1').catch((error: unknown) => error);
    expect(rejected).toBeInstanceOf(AgentError);
    expect((rejected as AgentError).status).toBe(429);
    // Another project is not affected.
    expect((await read(b, 'SELECT 1')).status).toBe('ok');
    await Promise.all(sleepers);
    expect((await read(a, 'SELECT 1')).status).toBe('ok');
  });

  it('isolation: no way into another project database', async () => {
    await run(b, "CREATE TABLE secret_b (v text); INSERT INTO secret_b VALUES ('b-only')");
    for (const sql of [
      `SELECT * FROM ${b.spec.databaseName}.public.secret_b`,
      "SELECT * FROM dblink('dbname=postgres', 'select 1') AS t(x int)",
      'CREATE EXTENSION dblink',
      "SELECT pg_read_file('/etc/passwd')",
      "COPY (SELECT 1) TO PROGRAM 'echo hi'",
    ]) {
      const result = await run(a, sql);
      expect(result.status).toBe('error');
    }
    // A role from project A cannot log in to the database of project B.
    const connect = await query
      .run(a.id, {
        sql: 'SELECT 1',
        mode: 'read',
        timeoutMs: 5000,
        maxRows: 10,
        maxBytes: 100_000,
        queryId: randomUUID(),
        database: b.spec.databaseName,
        role: a.spec.roleName,
        password: a.spec.password,
      })
      .catch((error: unknown) => error);
    expect(connect).toBeInstanceOf(AgentError);
  });

  describe('introspection', () => {
    beforeAll(async () => {
      const setup = await run(
        a,
        `CREATE SCHEMA shop;
         CREATE TABLE shop.customers (id serial PRIMARY KEY, email text NOT NULL UNIQUE, note text DEFAULT 'n');
         CREATE TABLE shop.orders (id bigserial PRIMARY KEY, customer_id int NOT NULL REFERENCES shop.customers(id), total numeric(10,2));
         CREATE INDEX orders_customer_idx ON shop.orders (customer_id);
         CREATE VIEW shop.big_orders AS SELECT * FROM shop.orders WHERE total > 100;
         CREATE FUNCTION shop.double_it(x int) RETURNS int LANGUAGE sql AS 'SELECT x * 2';
         CREATE TYPE shop.status AS ENUM ('new', 'paid');
         INSERT INTO shop.customers (email) VALUES ('a@x.test'), ('b@x.test');
         CREATE TABLE "we""ird" ("co""l" int PRIMARY KEY, other text);
         INSERT INTO "we""ird" VALUES (1, 'x'), (2, 'y');
         ANALYZE`,
      );
      expect(setup.status).toBe('ok');
    });

    it('lists schemas, tables with keys and indexes, views, functions, enums, extensions', async () => {
      const response = await instances
        .queryTarget(a.id)
        .then(() => query.introspect(a.id, { kind: 'catalog', ...creds(a) }));
      expect(response.kind).toBe('catalog');
      if (response.kind !== 'catalog') return;
      const { catalog } = response;
      expect(catalog.schemas.map((s) => s.name)).toEqual(
        expect.arrayContaining(['public', 'shop']),
      );
      expect(catalog.schemas.map((s) => s.name)).not.toContain('pg_catalog');
      const orders = catalog.tables.find((t) => t.name === 'orders')!;
      expect(orders.primaryKey).toEqual(['id']);
      expect(orders.foreignKeys[0]).toMatchObject({
        columns: ['customer_id'],
        referencedSchema: 'shop',
        referencedTable: 'customers',
        referencedColumns: ['id'],
      });
      expect(orders.indexes.map((i) => i.name)).toEqual(
        expect.arrayContaining(['orders_pkey', 'orders_customer_idx']),
      );
      const customers = catalog.tables.find((t) => t.name === 'customers')!;
      expect(customers.columns.find((c) => c.name === 'note')).toMatchObject({
        type: 'text',
        nullable: true,
        default: "'n'::text",
      });
      expect(customers.columns.find((c) => c.name === 'email')?.nullable).toBe(false);
      expect(customers.approxRows).toBe(2);
      expect(catalog.views.map((v) => v.name)).toContain('big_orders');
      expect(catalog.functions.find((f) => f.name === 'double_it')).toMatchObject({
        args: 'x integer',
        returnType: 'integer',
      });
      expect(catalog.enums.find((e) => e.name === 'status')?.values).toEqual(['new', 'paid']);
      expect(catalog.extensions.map((e) => e.name)).toContain('plpgsql');
    });

    it('hides system schemas unless asked', async () => {
      const shown = await query.introspect(a.id, {
        kind: 'schemas',
        showSystem: true,
        ...creds(a),
      });
      const hidden = await query.introspect(a.id, { kind: 'schemas', ...creds(a) });
      if (shown.kind !== 'schemas' || hidden.kind !== 'schemas') throw new Error('unexpected');
      expect(shown.schemas.map((s) => s.name)).toEqual(
        expect.arrayContaining(['pg_catalog', 'information_schema']),
      );
      expect(hidden.schemas.map((s) => s.name)).not.toContain('information_schema');
    });

    it('previews table data with paging and safe, quoted identifiers', async () => {
      const page = await query.introspect(a.id, {
        kind: 'tableData',
        schema: 'shop',
        table: 'customers',
        limit: 1,
        offset: 1,
        ...creds(a),
      });
      if (page.kind !== 'tableData') throw new Error('unexpected');
      expect(page.data.rows).toHaveLength(1);
      expect(page.data.hasMore).toBe(false);
      expect(page.data.orderBy).toEqual(['id']);

      const first = await query.introspect(a.id, {
        kind: 'tableData',
        schema: 'shop',
        table: 'customers',
        limit: 1,
        ...creds(a),
      });
      if (first.kind !== 'tableData') throw new Error('unexpected');
      expect(first.data.hasMore).toBe(true);

      // A table and a column whose real names contain quotes work, because they are quoted.
      const odd = await query.introspect(a.id, {
        kind: 'tableData',
        schema: 'public',
        table: 'we"ird',
        orderBy: 'co"l',
        orderDir: 'desc',
        ...creds(a),
      });
      if (odd.kind !== 'tableData') throw new Error('unexpected');
      expect(odd.data.rows.map((r) => r[0])).toEqual([2, 1]);
    });

    it('rejects names that are not in the catalog', async () => {
      const bad = (extra: object) =>
        query
          .introspect(a.id, {
            kind: 'tableData',
            schema: 'public',
            table: 'we"ird',
            ...creds(a),
            ...extra,
          })
          .catch((error: unknown) => error as AgentError);
      const unknownTable = await bad({ table: 'w_t"; DROP TABLE w_t; --' });
      expect((unknownTable as AgentError).status).toBe(404);
      const unknownSchema = await bad({ schema: 'public" OR "1"="1' });
      expect((unknownSchema as AgentError).status).toBe(404);
      const unknownColumn = await bad({ orderBy: 'co"l"; DROP TABLE w_t; --' });
      expect((unknownColumn as AgentError).status).toBe(400);
      expect((await read(a, 'SELECT count(*)::int FROM w_t')).statements[0]?.rows).toEqual([[2]]);
    });
  });
});
