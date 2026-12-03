/**
 * Docker integration tests: real containers, real Postgres. Opt in with
 *   RUN_DOCKER_TESTS=1 pnpm --filter @pg-pilot/agent test:docker
 * Uses apps/agent/.env (shared clusters are reused, so the superuser password must match).
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { Test } from '@nestjs/testing';
import type { AgentInstanceSpec } from '@pg-pilot/types';
import { Client } from 'pg';
import { AgentConfigModule } from '../config/config.module';
import { validateEnv } from '../config/env';
import { DockerService, LABEL_INSTANCE } from '../docker/docker.service';
import { InstancesModule } from './instances.module';
import { InstancesService } from './instances.service';

const describeDocker = process.env.RUN_DOCKER_TESTS === '1' ? describe : describe.skip;

function spec(kind: AgentInstanceSpec['kind'], overrides: Partial<AgentInstanceSpec> = {}) {
  const suffix = randomBytes(6).toString('hex');
  return {
    kind,
    postgresVersion: '16',
    databaseName: `spx_db_${suffix}`,
    roleName: `spx_u_${suffix}`,
    password: randomBytes(24).toString('base64url'),
    cpuLimit: kind === 'DEDICATED_CONTAINER' ? 1 : 0.5,
    memoryLimitMb: kind === 'DEDICATED_CONTAINER' ? 512 : 512,
    maxConnections: kind === 'DEDICATED_CONTAINER' ? 10 : 2,
    ...overrides,
  } satisfies AgentInstanceSpec;
}

async function connect(port: number, s: AgentInstanceSpec, database = s.databaseName) {
  const client = new Client({
    host: '127.0.0.1',
    port,
    user: s.roleName,
    password: s.password,
    database,
    connectionTimeoutMillis: 5000,
  });
  client.on('error', () => undefined);
  await client.connect();
  return client;
}

async function tryQuery(port: number, s: AgentInstanceSpec, database?: string) {
  try {
    const client = await connect(port, s, database);
    try {
      return (await client.query<{ v: string }>('SELECT version() AS v')).rows[0]?.v;
    } finally {
      await client.end();
    }
  } catch (error) {
    return `ERROR ${(error as { code?: string }).code ?? (error as Error).message}`;
  }
}

describeDocker('instances against real Docker', () => {
  let instances: InstancesService;
  let docker: DockerService;
  const created: string[] = [];

  beforeAll(async () => {
    const fromFile = existsSync('.env') ? parseEnv(readFileSync('.env', 'utf8')) : {};
    const env = validateEnv({ ...fromFile, ...process.env, NODE_ENV: 'test' });
    const moduleRef = await Test.createTestingModule({
      imports: [AgentConfigModule.forRoot(env), InstancesModule],
    }).compile();
    instances = moduleRef.get(InstancesService);
    docker = moduleRef.get(DockerService);
  });

  afterAll(async () => {
    for (const id of created) await instances.remove(id).catch(() => undefined);
  });

  describe('dedicated container', () => {
    const id = randomUUID();
    const s = spec('DEDICATED_CONTAINER');
    let port: number;

    it('creates a running, hardened container the tenant can use', async () => {
      created.push(id);
      const result = await instances.ensure(id, s);
      expect(result.status).toBe('RUNNING');
      port = result.port!;
      expect(await tryQuery(port, s)).toMatch(/^PostgreSQL 16\./);
      expect(await tryQuery(port, s, 'postgres')).toBe('ERROR 42501');

      const [info] = await docker.listContainers({ [LABEL_INSTANCE]: id });
      const inspect = await docker.inspect(info!.Id);
      expect(inspect.HostConfig.PortBindings?.['5432/tcp']).toEqual([
        { HostIp: '127.0.0.1', HostPort: String(port) },
      ]);
      expect(inspect.HostConfig.CapDrop).toEqual(['ALL']);
      expect(inspect.HostConfig.SecurityOpt).toContain('no-new-privileges:true');
      expect(inspect.HostConfig.RestartPolicy?.Name).toBe('unless-stopped');
    });

    it('is idempotent: creating again keeps one container and the same port', async () => {
      const again = await instances.ensure(id, s);
      expect(again.port).toBe(port);
      expect(await docker.listContainers({ [LABEL_INSTANCE]: id })).toHaveLength(1);
    });

    it('stops and starts', async () => {
      expect((await instances.stop(id)).status).toBe('STOPPED');
      expect(await tryQuery(port, s)).toMatch(/^ERROR/);
      expect((await instances.status(id)).status).toBe('STOPPED');
      expect((await instances.start(id)).status).toBe('RUNNING');
      expect(await tryQuery(port, s)).toMatch(/^PostgreSQL/);
    });

    it('deletes the container and its volume; deleting again succeeds', async () => {
      await instances.remove(id);
      expect(await docker.listContainers({ [LABEL_INSTANCE]: id })).toHaveLength(0);
      expect(await docker.listVolumes({ [LABEL_INSTANCE]: id })).toHaveLength(0);
      expect((await instances.status(id)).status).toBe('MISSING');
      await instances.remove(id);
    });
  });

  describe('shared database', () => {
    const a = { id: randomUUID(), s: spec('SHARED_DATABASE') };
    const b = { id: randomUUID(), s: spec('SHARED_DATABASE') };
    let port: number;

    it('creates isolated tenants in the shared cluster', async () => {
      created.push(a.id, b.id);
      port = (await instances.ensure(a.id, a.s)).port!;
      expect((await instances.ensure(b.id, b.s)).port).toBe(port);

      expect(await tryQuery(port, a.s)).toMatch(/^PostgreSQL 16\./);
      expect(await tryQuery(port, a.s, b.s.databaseName)).toBe('ERROR 42501');
      expect(await tryQuery(port, a.s, 'postgres')).toBe('ERROR 42501');
    });

    it('enforces the connection limit', async () => {
      const held = [await connect(port, a.s), await connect(port, a.s)];
      expect(await tryQuery(port, a.s)).toBe('ERROR 53300');
      await Promise.all(held.map((client) => client.end()));
    });

    it('is idempotent and refuses names owned by another instance', async () => {
      expect((await instances.ensure(a.id, a.s)).status).toBe('RUNNING');
      await expect(
        instances.ensure(randomUUID(), { ...b.s, roleName: 'spx_u_other1' }),
      ).rejects.toMatchObject({ code: 'conflict' });
    });

    it('pauses (refusing connections) and resumes', async () => {
      expect((await instances.stop(a.id)).status).toBe('STOPPED');
      expect(await tryQuery(port, a.s)).toMatch(/^ERROR/);
      expect((await instances.start(a.id)).status).toBe('RUNNING');
      expect(await tryQuery(port, a.s)).toMatch(/^PostgreSQL/);
    });

    it('drops the database and role on delete; deleting again succeeds', async () => {
      await instances.remove(a.id);
      expect((await instances.status(a.id)).status).toBe('MISSING');
      expect(await tryQuery(port, a.s)).toMatch(/^ERROR/);
      await instances.remove(a.id);
      expect(await tryQuery(port, b.s)).toMatch(/^PostgreSQL/);
    });
  });
});
