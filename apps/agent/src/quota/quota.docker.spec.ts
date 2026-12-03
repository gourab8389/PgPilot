import { randomUUID, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { Test } from '@nestjs/testing';
import { Client } from 'pg';
import { AgentConfigModule } from '../config/config.module';
import { validateEnv } from '../config/env';
import { InstancesService } from '../instances/instances.service';
import { ownerRoleName, withClient } from '../instances/tenant';
import { QuotaModule } from './quota.module';
import { QuotaAgentService } from './quota.service';
import { privilegeGuard } from './privilege-guard';
const suite = process.env.RUN_DOCKER_TESTS === '1' ? describe : describe.skip;
suite.each(['SHARED_DATABASE', 'DEDICATED_CONTAINER'] as const)(
  'durable privilege quota guard (%s)',
  (kind) => {
    it('blocks owner escalation and growth, preserves cleanup, and restores exact ACLs after a failed restore/restart', async () => {
      const env = validateEnv({
        ...parseEnv(readFileSync('.env', 'utf8')),
        ...process.env,
        NODE_ENV: 'test',
      });
      const module = await Test.createTestingModule({
        imports: [AgentConfigModule.forRoot(env), QuotaModule],
      }).compile();
      const instances = module.get(InstancesService),
        quota = module.get(QuotaAgentService);
      const suffix = randomBytes(5).toString('hex'),
        id = randomUUID();
      const spec = {
        kind,
        postgresVersion: '17' as const,
        databaseName: 'spx_quota_' + suffix,
        roleName: 'spx_quota_r_' + suffix,
        password: randomBytes(24).toString('base64url'),
        cpuLimit: 1,
        memoryLimitMb: 512,
        maxConnections: 20,
      };
      let client: Client | undefined;
      const connect = async () => {
        const b = await instances.backendOf(id);
        const c = new Client({
          host: '127.0.0.1',
          port: b.port,
          database: spec.databaseName,
          user: spec.roleName,
          password: spec.password,
        });
        c.on('error', () => undefined);
        await c.connect();
        return c;
      };
      const admin = async <T>(fn: (c: Client) => Promise<T>) => {
        const b = await instances.backendOf(id);
        return withClient(
          { port: b.port, password: b.adminPassword, database: b.databaseName },
          fn,
        );
      };
      const snapshot = () =>
        admin(async (c) => {
          const rows = await c.query(
            "SELECT relname,(SELECT jsonb_agg(to_jsonb(a) ORDER BY a.grantee,a.grantor,a.privilege_type) FROM aclexplode(coalesce(relacl,acldefault('r',relowner))) a) AS grants FROM pg_class WHERE relname IN ('quota_demo','quota_other') ORDER BY relname",
          );
          const funcs = await c.query(
            "SELECT prosecdef,(SELECT jsonb_agg(to_jsonb(a) ORDER BY a.grantee,a.grantor,a.privilege_type) FROM aclexplode(coalesce(proacl,acldefault('f',proowner))) a) AS grants FROM pg_proc WHERE proname='quota_elevate'",
          );
          const roles = await c.query('SELECT rolconfig FROM pg_roles WHERE rolname=$1', [
            spec.roleName,
          ]);
          return { rows: rows.rows, functions: funcs.rows, settings: roles.rows };
        });
      try {
        await instances.ensure(id, spec);
        client = await connect();
        await client.query(
          `CREATE TABLE quota_demo(id int PRIMARY KEY,v text);CREATE TABLE quota_other(id int);INSERT INTO quota_demo VALUES(1,'one'),(2,'two');GRANT SELECT, UPDATE(v) ON quota_demo TO PUBLIC;GRANT SELECT ON quota_demo TO ${spec.roleName} WITH GRANT OPTION;CREATE FUNCTION quota_elevate() RETURNS void LANGUAGE sql SECURITY DEFINER AS 'INSERT INTO quota_other VALUES(9)'`,
        );
        await admin(async (c) => {
          await c.query('CREATE TABLE public.admin_only(id integer)');
          await c.query(`ALTER DATABASE ${spec.databaseName} SET default_transaction_read_only=on`);
        });
        await expect(
          quota.freeSpace(id, {
            schema: 'public',
            table: 'admin_only',
            action: 'drop',
            confirmName: 'admin_only',
          }),
        ).rejects.toThrow('Table not found');
        const before = await snapshot();
        await quota.enforce(id, true);
        await expect(client.query('SELECT 1')).rejects.toBeDefined();
        await client.end();
        await quota.enforce(id, true); // Must retain the original snapshot.
        await instances.ensure(id, spec); // Reconciliation must not restore owner escalation.
        expect(await quota.usage(id)).toMatchObject({ readOnly: true, guarded: true });
        client = await connect();
        await client.query('BEGIN READ WRITE');
        await expect(client.query('INSERT INTO quota_demo VALUES(3,NULL)')).rejects.toMatchObject({
          code: '42501',
        });
        await client.query('ROLLBACK');
        await expect(
          client.query(`SET ROLE ${ownerRoleName(spec.roleName)}`),
        ).rejects.toMatchObject({ code: '42501' });
        await client.query('SET ROLE NONE;SET default_transaction_read_only=off');
        await expect(client.query("UPDATE quota_demo SET v='changed'")).rejects.toMatchObject({
          code: '42501',
        });
        await expect(client.query('CREATE TEMP TABLE bypass(id int)')).rejects.toMatchObject({
          code: '42501',
        });
        await expect(client.query('CREATE TABLE bypass(id int)')).rejects.toMatchObject({
          code: '42501',
        });
        await expect(client.query('SELECT quota_elevate()')).rejects.toMatchObject({
          code: '42501',
        });
        // PostgreSQL may warn and grant nothing when only a subset of privileges is held.
        await client.query('GRANT INSERT ON quota_demo TO PUBLIC');
        await expect(client.query('INSERT INTO quota_demo VALUES(9,NULL)')).rejects.toMatchObject({
          code: '42501',
        });
        await expect(client.query('SELECT lo_create(0)')).rejects.toMatchObject({ code: '42501' });
        await client.query('DELETE FROM quota_demo WHERE id=2');
        await client.query('TRUNCATE quota_other');
        expect((await client.query('SELECT count(*) FROM quota_demo')).rows[0].count).toBe('1');
        await quota.freeSpace(id, { schema: 'public', table: 'quota_demo', action: 'vacuum' });
        await expect(
          quota.freeSpace(id, {
            schema: 'public',
            table: 'quota_other',
            action: 'drop',
            confirmName: 'wrong',
          }),
        ).rejects.toThrow('exact table name');
        await quota.freeSpace(id, {
          schema: 'public',
          table: 'quota_other',
          action: 'drop',
          confirmName: 'quota_other',
        });
        // Fail a real restore transaction mid-way. A new service instance must be able to recover.
        await admin(async (c) => {
          const original = c.query.bind(c);
          let restored = 0;
          c.query = ((text: unknown, ...args: unknown[]) => {
            if (typeof text === 'string' && /\bGRANT\s/.test(text) && ++restored === 2)
              return Promise.reject(new Error('synthetic interruption'));
            return (original as (...args: unknown[]) => unknown)(text, ...args);
          }) as typeof c.query;
          await expect(privilegeGuard(c, spec.databaseName, spec.roleName, false)).rejects.toThrow(
            'synthetic interruption',
          );
        });
        expect((await quota.usage(id)).guarded).toBe(true);
        await client.end();
        await new QuotaAgentService(instances).enforce(id, false);
        client = await connect();
        await client.query("INSERT INTO quota_demo VALUES(3,'restored')");
        const after = await snapshot();
        expect(after.rows).toEqual(before.rows.filter((r) => r.relname !== 'quota_other'));
        expect(after.functions).toEqual(before.functions);
        expect(after.settings).toEqual(before.settings);
        await quota.enforce(id, false);
        await client.end();
        expect((await quota.usage(id)).guarded).toBe(false);
        if (process.env.RUN_QUOTA_BENCHMARK === '1') {
          client = await connect();
          await client.query(
            'CREATE TABLE quota_bulk(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,payload text)',
          );
          const initial = (await quota.usage(id)).databaseBytes;
          const nominal = initial + 8 * 1024 ** 2,
            hard = nominal * 1.02,
            started = Date.now();
          // A bounded burst completes between the same 10-second near-limit samples used in production.
          for (let batch = 0; batch < 8; batch++)
            await client.query(
              'INSERT INTO quota_bulk(payload) SELECT repeat(md5(random()::text),32) FROM generate_series(1,10000)',
            );
          const writerMs = Date.now() - started;
          const remaining = Math.max(0, 10000 - writerMs);
          await new Promise((resolve) => setTimeout(resolve, remaining));
          const measured = (await quota.usage(id)).databaseBytes;
          await quota.enforce(id, true);
          await client.end();
          client = await connect();
          await expect(
            client.query("INSERT INTO quota_bulk(payload) VALUES('blocked')"),
          ).rejects.toMatchObject({ code: '42501' });
          await quota.enforce(id, false);
          await client.end();
          client = await connect();
          await client.query("INSERT INTO quota_bulk(payload) VALUES('restored')");
          const metrics = {
            tier: kind,
            pollMs: 10000,
            burstRows: 80000,
            writerMs,
            initialBytes: initial,
            nominalLimitBytes: nominal,
            gracePercent: 2,
            enforcementThresholdBytes: Math.ceil(hard),
            measuredBytes: measured,
            overshootMiB: Math.round((Math.max(0, measured - hard) / 1024 ** 2) * 100) / 100,
          };
          const { writeFileSync } = await import('node:fs');
          const { tmpdir } = await import('node:os');
          const { join } = await import('node:path');
          writeFileSync(
            join(tmpdir(), `spernix-quota-overshoot-${kind}.json`),
            JSON.stringify(metrics, null, 2),
            'utf8',
          );
          console.log('Quota overshoot', JSON.stringify(metrics));
        }
      } finally {
        await client?.end().catch(() => undefined);
        await quota.enforce(id, false).catch(() => undefined);
        await instances.remove(id).catch(() => undefined);
        await module.close();
      }
    }, 300000);
  },
);
