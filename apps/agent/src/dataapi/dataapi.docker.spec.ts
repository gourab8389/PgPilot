/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Docker integration tests for the Data API (PostgREST) and Realtime on real Postgres
 * containers (a shared cluster project and a dedicated one).
 *   RUN_DOCKER_TESTS=1 pnpm --filter @pg-pilot/agent test:docker dataapi
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { Test } from '@nestjs/testing';
import type { AgentDataApiSpec, AgentInstanceSpec, AgentRealtimeChange } from '@pg-pilot/types';
import { signHs256 } from '@pg-pilot/types/project-keys';
import { Client } from 'pg';
import { AgentConfigModule } from '../config/config.module';
import { validateEnv, type AgentEnv } from '../config/env';
import { InstancesModule } from '../instances/instances.module';
import { InstancesService } from '../instances/instances.service';
import { ownerRoleName, withClient } from '../instances/tenant';
import { RealtimeService } from '../realtime/realtime.service';
import { DataApiModule } from './dataapi.module';
import { dataApiRoles, DataApiService, dataApiContainerName } from './dataapi.service';

const describeDocker = process.env.RUN_DOCKER_TESTS === '1' ? describe : describe.skip;

const instanceSpec = (kind: AgentInstanceSpec['kind']): AgentInstanceSpec => {
  const suffix = randomBytes(6).toString('hex');
  return {
    kind,
    postgresVersion: '17',
    databaseName: `spx_d_${suffix}`,
    roleName: `spx_dr_${suffix}`,
    password: randomBytes(24).toString('base64url'),
    cpuLimit: 0.5,
    memoryLimitMb: 512,
    maxConnections: 20,
  };
};
const dataSpec = (): AgentDataApiSpec => ({
  exposedSchemas: ['public'],
  maxRows: 1000,
  internalSecret: randomBytes(32).toString('base64url'),
});
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface Project {
  id: string;
  spec: AgentInstanceSpec;
  data: AgentDataApiSpec;
  roles: ReturnType<typeof dataApiRoles>;
  port: number;
}

describeDocker('Data API and Realtime against real Docker', () => {
  let env: AgentEnv;
  let instances: InstancesService;
  let dataApi: DataApiService;
  let realtime: RealtimeService;
  const created: string[] = [];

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

  async function project(kind: AgentInstanceSpec['kind']): Promise<Project> {
    const id = randomUUID();
    const spec = instanceSpec(kind);
    await instances.ensure(id, spec);
    created.push(id);
    const data = dataSpec();
    const status = await dataApi.ensure(id, data);
    expect(status).toMatchObject({ status: 'RUNNING' });
    return { id, spec, data, roles: dataApiRoles(spec.roleName), port: status.port! };
  }

  /** What the gateway does: an internal JWT carrying the namespaced role. */
  const token = (p: Project, role: 'anon' | 'authenticated' | 'service', claims: Record<string, unknown> = {}) =>
    signHs256(p.data.internalSecret, {
      role: p.roles[role],
      spx_role: role === 'service' ? 'service_role' : role,
      exp: Math.floor(Date.now() / 1000) + 60,
      ...claims,
    });
  const get = (p: Project, path: string, jwt?: string) =>
    fetch(`http://127.0.0.1:${p.port}${path}`, {
      headers: jwt ? { authorization: `Bearer ${jwt}` } : {},
    });

  let shared: Project;
  let dedicated: Project;

  beforeAll(async () => {
    const fromFile = existsSync('.env') ? parseEnv(readFileSync('.env', 'utf8')) : {};
    env = validateEnv({ ...fromFile, ...process.env, NODE_ENV: 'test' });
    const moduleRef = await Test.createTestingModule({
      imports: [AgentConfigModule.forRoot(env), InstancesModule, DataApiModule],
    }).compile();
    await moduleRef.init();
    instances = moduleRef.get(InstancesService);
    dataApi = moduleRef.get(DataApiService);
    realtime = moduleRef.get(RealtimeService);
    shared = await project('SHARED_DATABASE');
    dedicated = await project('DEDICATED_CONTAINER');
    for (const p of [shared, dedicated]) {
      await sql(
        p.id,
        `CREATE TABLE notes (id serial PRIMARY KEY, body text NOT NULL, is_public boolean NOT NULL DEFAULT false);
         INSERT INTO notes (body, is_public) VALUES ('one', true), ('two', true), ('secret', false);
         CREATE TABLE no_key (a int);`,
      );
      await dataApi.reload(p.id);
    }
    await sleep(1500);
  }, 600_000);

  afterAll(async () => {
    for (const id of created) {
      await dataApi.remove(id, true).catch(() => undefined);
      await realtime.disable(id).catch(() => undefined);
      await instances.remove(id).catch(() => undefined);
    }
    await realtime.onModuleDestroy();
  }, 300_000);

  describe.each([
    ['STARTER (shared cluster)', () => shared],
    ['DEDICATED (own container)', () => dedicated],
  ])('%s', (_label, pick) => {
    it('creates namespaced roles: only service_role bypasses RLS, the connector only SETs ROLE', async () => {
      const p = pick();
      const backend = await instances.backendOf(p.id);
      await withClient(
        { port: backend.port, password: backend.adminPassword, database: backend.databaseName },
        async (client) => {
          const roles = await client.query(
            'SELECT rolname, rolbypassrls, rolcanlogin FROM pg_roles WHERE rolname = ANY($1) ORDER BY rolname',
            [Object.values(p.roles)],
          );
          const byName = Object.fromEntries(roles.rows.map((r) => [r.rolname, r]));
          expect(byName[p.roles.service].rolbypassrls).toBe(true);
          expect(byName[p.roles.anon].rolbypassrls).toBe(false);
          expect(byName[p.roles.authenticated].rolbypassrls).toBe(false);
          expect(byName[p.roles.connector].rolcanlogin).toBe(true);
          expect(byName[p.roles.anon].rolcanlogin).toBe(false);
          const members = await client.query(
            `SELECT r.rolname AS role, m.set_option, m.inherit_option
               FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.roleid JOIN pg_roles u ON u.oid = m.member
              WHERE u.rolname = $1`,
            [p.roles.connector],
          );
          expect(members.rows.map((r) => r.role).sort()).toEqual(
            [p.roles.anon, p.roles.authenticated, p.roles.service].sort(),
          );
          expect(members.rows.every((r) => r.set_option === true && r.inherit_option === false)).toBe(true);
        },
      );
    });

    it('runs hardened: read-only, no capabilities, loopback port only, data network, limits', async () => {
      const p = pick();
      const info = await (dataApi as unknown as { docker: { inspect: (n: string) => Promise<any> } }).docker.inspect(
        dataApiContainerName(p.id),
      );
      expect(info.HostConfig.ReadonlyRootfs).toBe(true);
      expect(info.HostConfig.CapDrop).toEqual(['ALL']);
      expect(info.HostConfig.SecurityOpt).toContain('no-new-privileges');
      expect(info.HostConfig.Privileged).toBe(false);
      expect(info.HostConfig.NetworkMode).toBe(env.DATA_NETWORK);
      expect(info.HostConfig.Memory).toBe(env.DATAAPI_MEMORY_MB * 1024 * 1024);
      expect(info.HostConfig.PidsLimit).toBeGreaterThan(0);
      expect(info.HostConfig.LogConfig.Config['max-size']).toBeDefined();
      const bindings = Object.values(info.HostConfig.PortBindings).flat() as { HostIp: string }[];
      expect(bindings.every((b) => b.HostIp === '127.0.0.1')).toBe(true);
    });

    it('refuses anon on a table nobody granted, then allows it with a grant and RLS', async () => {
      const p = pick();
      const refused = await get(p, '/notes', token(p, 'anon'));
      expect(refused.status).toBeGreaterThanOrEqual(400);
      expect(((await refused.json()) as { code: string }).code).toBe('42501');

      await sql(
        p.id,
        `ALTER TABLE notes ENABLE ROW LEVEL SECURITY;
         CREATE POLICY public_notes ON notes FOR SELECT USING (is_public AND auth.role() IN ('anon', 'authenticated'));`,
      );
      await dataApi.setGrants(p.id, ['public'], 'public', 'notes', 'anon', ['select']);
      await sleep(800);
      const seen = (await (await get(p, '/notes?select=body&order=id', token(p, 'anon'))).json()) as { body: string }[];
      expect(seen.map((r) => r.body)).toEqual(['one', 'two']);

      // service_role bypasses row security and sees everything.
      const all = (await (await get(p, '/notes?select=body&order=id', token(p, 'service'))).json()) as { body: string }[];
      expect(all.map((r) => r.body)).toEqual(['one', 'two', 'secret']);

      // anon may not write: only SELECT was granted.
      const write = await fetch(`http://127.0.0.1:${p.port}/notes`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token(p, 'anon')}`, 'content-type': 'application/json' },
        body: JSON.stringify({ body: 'x' }),
      });
      expect(write.status).toBeGreaterThanOrEqual(400);

      // authenticated has no grant yet, then does with its own.
      expect((await get(p, '/notes', token(p, 'authenticated', { sub: 'user-1' }))).status).toBeGreaterThanOrEqual(400);
      await dataApi.setGrants(p.id, ['public'], 'public', 'notes', 'authenticated', ['select', 'insert']);
      await sleep(800);
      const user = (await (await get(p, '/notes?select=body&order=id', token(p, 'authenticated', { sub: 'user-1' }))).json()) as {
        body: string;
      }[];
      expect(user.map((r) => r.body)).toEqual(['one', 'two']);

      const listed = await dataApi.tables(p.id, ['public']);
      const notes = listed.find((t) => t.table === 'notes')!;
      expect(notes).toMatchObject({ rlsEnabled: true, anon: ['select'], authenticated: ['select', 'insert'] });
      expect(listed.find((t) => t.table === 'no_key')).toMatchObject({ rlsEnabled: false, anon: [] });
    });

    it('rejects a JWT signed with another secret, an expired one and an unknown role', async () => {
      const p = pick();
      const bad = signHs256('x'.repeat(40), { role: p.roles.service, exp: Math.floor(Date.now() / 1000) + 60 });
      expect((await get(p, '/notes', bad)).status).toBe(401);
      const old = signHs256(p.data.internalSecret, { role: p.roles.service, exp: Math.floor(Date.now() / 1000) - 300 });
      expect((await get(p, '/notes', old)).status).toBe(401);
      const stranger = signHs256(p.data.internalSecret, { role: 'postgres', exp: Math.floor(Date.now() / 1000) + 60 });
      expect((await get(p, '/notes', stranger)).status).toBeGreaterThanOrEqual(400);
    });

    it('INSERT on a table with a serial key works for anon once granted, and the sequence is revoked with it', async () => {
      const p = pick();
      await sql(p.id, 'CREATE TABLE serial_t (id serial PRIMARY KEY, v text); CREATE TABLE ident_t (id int GENERATED ALWAYS AS IDENTITY PRIMARY KEY, v text)');
      await dataApi.reload(p.id);
      for (const table of ['serial_t', 'ident_t']) {
        await dataApi.setGrants(p.id, ['public'], 'public', table, 'anon', ['select', 'insert']);
      }
      await sleep(800);
      for (const table of ['serial_t', 'ident_t']) {
        const insert = await fetch(`http://127.0.0.1:${p.port}/${table}`, {
          method: 'POST',
          headers: { authorization: `Bearer ${token(p, 'anon')}`, 'content-type': 'application/json' },
          body: JSON.stringify({ v: 'x' }),
        });
        expect(insert.status).toBe(201);
      }
      await dataApi.setGrants(p.id, ['public'], 'public', 'serial_t', 'anon', ['select']);
      await sleep(800);
      const denied = await fetch(`http://127.0.0.1:${p.port}/serial_t`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token(p, 'anon')}`, 'content-type': 'application/json' },
        body: JSON.stringify({ v: 'y' }),
      });
      expect(denied.status).toBeGreaterThanOrEqual(400);
      await sql(p.id, 'DROP TABLE serial_t, ident_t');
    });

    it('enable RLS turns it on for exactly that table, even with a hostile table name', async () => {
      const p = pick();
      const weird = 'evil"; DROP TABLE bystander; --';
      await sql(p.id, `CREATE TABLE bystander (id int); CREATE TABLE "${weird.replace(/"/g, '""')}" (id int); CREATE TABLE plain_rls (id int)`);
      const state = async () =>
        Object.fromEntries(
          (
            await sql(p.id, `SELECT relname, relrowsecurity FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r'`)
          ).rows.map((r: { relname: string; relrowsecurity: boolean }) => [r.relname, r.relrowsecurity]),
        );
      expect(await state()).toMatchObject({ bystander: false, plain_rls: false });
      await dataApi.enableRls(p.id, ['public'], 'public', 'plain_rls');
      await dataApi.enableRls(p.id, ['public'], 'public', weird);
      expect(await state()).toMatchObject({ bystander: false, plain_rls: true, [weird]: true });
      await expect(dataApi.enableRls(p.id, ['public'], 'public', 'no_such_table')).rejects.toMatchObject({ status: 404 });
      await expect(dataApi.enableRls(p.id, ['public'], 'pg_catalog', 'pg_class')).rejects.toMatchObject({ status: 400 });
      await sql(p.id, `DROP TABLE bystander, plain_rls, "${weird.replace(/"/g, '""')}"`);
    });

    it('stops when idle and starts again on demand', async () => {
      const p = pick();
      expect(await dataApi.stop(p.id)).toMatchObject({ status: 'IDLE_STOPPED', port: null });
      await expect(get(p, '/notes', token(p, 'service'))).rejects.toBeTruthy();
      const started = await dataApi.start(p.id);
      expect(started.status).toBe('RUNNING');
      p.port = started.port!;
      expect((await get(p, '/notes?select=id', token(p, 'service'))).status).toBe(200);
    });
  });

  it('isolates two projects on the shared cluster', async () => {
    const other = await project('SHARED_DATABASE');
    const backendA = await instances.backendOf(shared.id);
    const backendB = await instances.backendOf(other.id);
    expect(backendA.containerName).toBe(backendB.containerName); // the same cluster
    // The connector of A cannot even connect to B's database.
    const connector = new Client({
      host: '127.0.0.1',
      port: backendA.port,
      user: shared.roles.connector,
      password: (dataApi as unknown as { connectorPassword: (id: string) => string }).connectorPassword(shared.id),
      database: backendB.databaseName,
      connectionTimeoutMillis: 5000,
    });
    connector.on('error', () => undefined);
    await expect(connector.connect()).rejects.toMatchObject({ code: '42501' });
    await connector.end().catch(() => undefined);
    // A's tokens mean nothing to B's PostgREST.
    expect((await get(other, '/', token(shared, 'service'))).status).toBe(401);
    // B's roles hold no privilege on A's table.
    await withClient(
      { port: backendA.port, password: backendA.adminPassword, database: backendA.databaseName },
      async (client) => {
        const check = await client.query(`SELECT has_table_privilege($1, 'public.notes', 'SELECT') AS ok`, [
          other.roles.service,
        ]);
        expect(check.rows[0].ok).toBe(false);
      },
    );
  }, 300_000);

  describe('realtime', () => {
    it('delivers INSERT, UPDATE and DELETE in order, and hides rows the role cannot read', async () => {
      const p = shared;
      expect(await realtime.setTables(p.id, ['public.notes'])).toEqual({ tables: ['public.notes'] });
      const events: AgentRealtimeChange[] = [];
      const off = await realtime.subscribe(p.id, (change) => events.push(change));
      await sleep(300);
      await sql(p.id, `INSERT INTO notes (id, body, is_public) VALUES (100, 'live', true), (101, 'hidden', false)`);
      await sql(p.id, `UPDATE notes SET body = 'live2' WHERE id = 100`);
      await sql(p.id, `DELETE FROM notes WHERE id IN (100, 101)`);
      const deadline = Date.now() + 5000;
      while (events.length < 5 && Date.now() < deadline) await sleep(50);
      off();
      expect(events.map((e) => [e.op, e.pk.id])).toEqual([
        ['INSERT', 100],
        ['INSERT', 101],
        ['UPDATE', 100],
        ['DELETE', 100],
        ['DELETE', 101],
      ]);
      expect(events.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5]);
      // Notifications carry no row data.
      expect(JSON.stringify(events)).not.toContain('live');

      await sql(p.id, `INSERT INTO notes (id, body, is_public) VALUES (200, 'peek', true), (201, 'private', false)`);
      const visible = (role: 'anon' | 'authenticated' | 'service_role', id: number) =>
        realtime.visible(p.id, { role, claims: { sub: 'u' }, op: 'INSERT', schema: 'public', table: 'notes', pk: { id } });
      expect(await visible('anon', 200)).toMatchObject({ visible: true, row: { body: 'peek' } });
      expect(await visible('anon', 201)).toMatchObject({ visible: false, row: null });
      expect(await visible('service_role', 201)).toMatchObject({ visible: true, row: { body: 'private' } });
    });

    it('delivers nothing to a role without SELECT on the table', async () => {
      const p = shared;
      await sql(p.id, `CREATE TABLE ledger (id int PRIMARY KEY, amount int)`);
      await realtime.setTables(p.id, ['public.ledger']);
      const result = await realtime.visible(p.id, {
        role: 'anon',
        claims: {},
        op: 'DELETE',
        schema: 'public',
        table: 'ledger',
        pk: { id: 1 },
      });
      expect(result).toMatchObject({ visible: false, row: null });
      const service = await realtime.visible(p.id, {
        role: 'service_role',
        claims: {},
        op: 'DELETE',
        schema: 'public',
        table: 'ledger',
        pk: { id: 1 },
      });
      expect(service.visible).toBe(true);
    });

    it('refuses a table without a primary key and removes triggers on disable', async () => {
      const p = shared;
      await expect(realtime.setTables(p.id, ['public.no_key'])).rejects.toMatchObject({ status: 400 });
      await realtime.setTables(p.id, ['public.notes']);
      expect((await realtime.status(p.id)).tables).toEqual(['public.notes']);
      await realtime.disable(p.id);
      const backend = await instances.backendOf(p.id);
      await withClient(
        { port: backend.port, password: backend.adminPassword, database: backend.databaseName },
        async (client) => {
          const triggers = await client.query(`SELECT 1 FROM pg_trigger WHERE tgname = 'spx_rt_notify'`);
          const schema = await client.query(`SELECT 1 FROM pg_namespace WHERE nspname = 'spx_realtime'`);
          expect(triggers.rowCount).toBe(0);
          expect(schema.rowCount).toBe(0);
        },
      );
    });

    it('keeps the database healthy when nobody listens: no slot, no WAL held back', async () => {
      const p = dedicated;
      await sql(p.id, `CREATE TABLE firehose (id serial PRIMARY KEY, v text)`);
      await realtime.setTables(p.id, ['public.firehose']);
      const backend = await instances.backendOf(p.id);
      const walBefore = await walBytes(backend);
      await sql(p.id, `INSERT INTO firehose (v) SELECT md5(g::text) FROM generate_series(1, 100000) g`);
      await sql(p.id, `CHECKPOINT`).catch(() => undefined);
      await withClient(
        { port: backend.port, password: backend.adminPassword, database: backend.databaseName },
        async (client) => {
          const slots = await client.query('SELECT count(*)::int AS n FROM pg_replication_slots');
          expect(slots.rows[0].n).toBe(0);
        },
      );
      const walAfter = await walBytes(backend);
      // Only the data written: nothing accumulates for an absent consumer.
      expect(walAfter - walBefore).toBeLessThan(200 * 1024 * 1024);
    }, 300_000);
  });

  it('removes the roles and the container with the project', async () => {
    const p = await project('SHARED_DATABASE');
    const backend = await instances.backendOf(p.id);
    await dataApi.remove(p.id, true);
    expect((await dataApi.status(p.id)).status).toBe('DISABLED');
    await withClient({ port: backend.port, password: backend.adminPassword }, async (client) => {
      const left = await client.query('SELECT rolname FROM pg_roles WHERE rolname = ANY($1)', [Object.values(p.roles)]);
      expect(left.rowCount).toBe(0);
    });
  }, 300_000);
});

async function walBytes(backend: { port: number; adminPassword: string; databaseName: string }): Promise<number> {
  return withClient(
    { port: backend.port, password: backend.adminPassword, database: backend.databaseName },
    async (client) => {
      const result = await client.query(`SELECT pg_wal_lsn_diff(pg_current_wal_lsn(), '0/0')::bigint AS bytes`);
      return Number(result.rows[0].bytes);
    },
  );
}
