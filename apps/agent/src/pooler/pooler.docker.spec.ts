/**
 * Pooler integration tests against real Docker. Opt in with
 *   RUN_DOCKER_TESTS=1 pnpm --filter @pg-pilot/agent test:docker
 * Needs infra/certs (pnpm certs:dev). Replaces the pooler routes of the local agent while it
 * runs; the API's reconciler restores them within a minute.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { Test } from '@nestjs/testing';
import type { AgentInstanceSpec, PoolerRoute } from '@pg-pilot/types';
import { scramSha256Verifier } from '@pg-pilot/types/agent-signing';
import { Client } from 'pg';
import { AgentConfigModule } from '../config/config.module';
import { validateEnv, type AgentEnv } from '../config/env';
import { InstancesModule } from '../instances/instances.module';
import { InstancesService } from '../instances/instances.service';
import { PoolerModule } from './pooler.module';
import { PoolerService } from './pooler.service';

const describeDocker = process.env.RUN_DOCKER_TESTS === '1' ? describe : describe.skip;

async function query(port: number, user: string, password: string, database: string, tls = true) {
  const client = new Client({
    host: '127.0.0.1',
    port,
    user,
    password,
    database,
    ssl: tls ? { rejectUnauthorized: false } : false,
    connectionTimeoutMillis: 8000,
  });
  client.on('error', () => undefined);
  try {
    await client.connect();
    return (await client.query<{ v: number }>('SELECT 1 AS v')).rows[0]?.v === 1
      ? 'OK'
      : 'UNEXPECTED';
  } catch (error) {
    return `ERROR ${(error as Error).message}`;
  } finally {
    await client.end().catch(() => undefined);
  }
}

describeDocker('PgBouncer pooler against real Docker', () => {
  let env: AgentEnv;
  let instances: InstancesService;
  let pooler: PoolerService;
  const id = randomUUID();
  const suffix = randomBytes(5).toString('hex');
  const spec: AgentInstanceSpec = {
    kind: 'SHARED_DATABASE',
    postgresVersion: '17',
    databaseName: `spx_db_${suffix}`,
    roleName: `spx_u_${suffix}`,
    password: randomBytes(24).toString('base64url'),
    cpuLimit: 0.5,
    memoryLimitMb: 512,
    maxConnections: 10,
  };
  const route = (password = spec.password): PoolerRoute => ({
    databaseName: spec.databaseName,
    roleName: spec.roleName,
    scramVerifier: scramSha256Verifier(spec.roleName, password),
    backendHost: 'spernix-shared-pg17',
    backendPort: 5432,
    maxConnections: spec.maxConnections,
  });

  async function boot() {
    const fromFile = existsSync('.env') ? parseEnv(readFileSync('.env', 'utf8')) : {};
    env = validateEnv({ ...fromFile, ...process.env, NODE_ENV: 'test' });
    const moduleRef = await Test.createTestingModule({
      imports: [AgentConfigModule.forRoot(env), InstancesModule, PoolerModule],
    }).compile();
    return {
      instances: moduleRef.get(InstancesService),
      pooler: moduleRef.get(PoolerService),
    };
  }

  beforeAll(async () => {
    ({ instances, pooler } = await boot());
    await instances.ensure(id, spec);
  });

  afterAll(async () => {
    await instances.remove(id).catch(() => undefined);
    await pooler.apply([]).catch(() => undefined);
  });

  it('applies routes once, then reports no change', async () => {
    expect((await pooler.apply([route()])).changed).toBe(true);
    expect((await pooler.apply([route()])).changed).toBe(false);
    const state = await pooler.state();
    expect(state.routeCount).toBe(1);
    expect(state.containers.map((c) => c.status)).toEqual(['running', 'running']);
  });

  it('connects through both pooler ports over TLS and refuses plain connections', async () => {
    for (const port of [env.POOLER_TX_PORT, env.POOLER_SESSION_PORT]) {
      expect(await query(port, spec.roleName, spec.password, spec.databaseName)).toBe('OK');
      expect(await query(port, spec.roleName, spec.password, spec.databaseName, false)).toMatch(
        /^ERROR/,
      );
    }
  });

  it('refuses a wrong password and a database that has no route', async () => {
    const port = env.POOLER_TX_PORT;
    expect(
      await query(port, spec.roleName, 'wrong_password_0123456789abcdef', spec.databaseName),
    ).toMatch(/^ERROR/);
    expect(await query(port, spec.roleName, spec.password, 'postgres')).toMatch(/^ERROR/);
    expect(await query(port, spec.roleName, spec.password, 'pgbouncer')).toMatch(/^ERROR/);
  });

  it('keeps routes across an agent restart (a new agent finds them in the containers)', async () => {
    const restarted = await boot();
    expect((await restarted.pooler.state()).routeCount).toBe(1);
    expect((await restarted.pooler.apply([route()])).changed).toBe(false);
    expect(await query(env.POOLER_TX_PORT, spec.roleName, spec.password, spec.databaseName)).toBe(
      'OK',
    );
  });

  it('rotates the password: sessions end, the old password fails, the new one works', async () => {
    const direct = new Client({
      host: '127.0.0.1',
      port: env.POOLER_SESSION_PORT,
      user: spec.roleName,
      password: spec.password,
      database: spec.databaseName,
      ssl: { rejectUnauthorized: false },
    });
    direct.on('error', () => undefined);
    await direct.connect();

    const next = randomBytes(24).toString('base64url');
    await instances.rotatePassword(id, next);
    await pooler.apply([route(next)]);

    await expect(direct.query('SELECT 1')).rejects.toThrow();
    await direct.end().catch(() => undefined);
    for (const port of [env.POOLER_TX_PORT, env.POOLER_SESSION_PORT]) {
      expect(await query(port, spec.roleName, spec.password, spec.databaseName)).toMatch(/^ERROR/);
      // PgBouncer may cache a failed server login for server_login_retry (1s) after a reset.
      const started = Date.now();
      let result = await query(port, spec.roleName, next, spec.databaseName);
      while (result !== 'OK' && Date.now() - started < 10_000) {
        await new Promise((r) => setTimeout(r, 500));
        result = await query(port, spec.roleName, next, spec.databaseName);
      }
      expect(result).toBe('OK');
    }
  });

  it('removes a route and refuses the connection afterwards', async () => {
    await pooler.apply([]);
    for (const port of [env.POOLER_TX_PORT, env.POOLER_SESSION_PORT]) {
      expect(await query(port, spec.roleName, spec.password, spec.databaseName)).toMatch(/^ERROR/);
    }
    expect((await pooler.state()).routeCount).toBe(0);
  });
});
