import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { PoolerRoute } from '@pg-pilot/types';
import {
  poolerRoutesHash,
  scramSha256Verifier,
  signAgentRequest,
} from '@pg-pilot/types/agent-signing';
import request from 'supertest';
import { AppModule } from '../app.module';
import { validateEnv } from '../config/env';
import { STORAGE_TEST_ENV } from '../config/test-env';
import { InstancesService } from '../instances/instances.service';
import {
  poolLimits,
  poolerRoutesSchema,
  renderIni,
  renderUserlist,
  routesHash,
} from './pooler-config';
import { PoolerService, poolerContainerOptions, PGBOUNCER_IMAGE } from './pooler.service';
import { createTar, readFirstTarFile } from './tar';

const PASSWORD = 'PlainPassword_0123456789abcdef';

function route(n: number, overrides: Partial<PoolerRoute> = {}): PoolerRoute {
  return {
    databaseName: `spx_db_${n}`,
    roleName: `spx_u_${n}`,
    scramVerifier: scramSha256Verifier(`spx_u_${n}`, PASSWORD + n),
    backendHost: 'spernix-shared-pg17',
    backendPort: 5432,
    maxConnections: 20,
    ...overrides,
  };
}

describe('pooler config generation', () => {
  const routes = [route(2), route(1)];

  it('writes verifiers only: no plaintext password anywhere in the files', () => {
    const userlist = renderUserlist(routes);
    const ini = renderIni(routes, 'transaction');
    for (const text of [userlist, ini]) {
      expect(text).not.toContain(PASSWORD);
    }
    expect(userlist.trim().split('\n')).toEqual([
      `"spx_u_1" "${routes[1]!.scramVerifier}"`,
      `"spx_u_2" "${routes[0]!.scramVerifier}"`,
    ]);
    expect(userlist).toMatch(/SCRAM-SHA-256\$4096:/);
  });

  it('configures SCRAM auth, required TLS and no admin console', () => {
    const ini = renderIni(routes, 'transaction');
    expect(ini).toContain('auth_type = scram-sha-256');
    expect(ini).toContain('client_tls_sslmode = require');
    expect(ini).toContain('admin_users = \n');
    expect(ini).toContain('unix_socket_dir = \n');
    expect(ini).toContain('pool_mode = transaction');
    expect(ini).toContain('max_prepared_statements = 200');
    expect(renderIni(routes, 'session')).toContain('pool_mode = session');
  });

  it('limits each database to the project connection limit with a reserve', () => {
    const ini = renderIni([route(1, { maxConnections: 20 })], 'transaction');
    const { maxDbConnections } = poolLimits(20, 'transaction');
    expect(ini).toContain(`spx_db_1 = host=spernix-shared-pg17 port=5432 dbname=spx_db_1`);
    expect(ini).toContain(`max_db_connections=${maxDbConnections}`);
    // The two pools together never exceed the limit, and some connections stay free.
    const total =
      poolLimits(20, 'transaction').maxDbConnections + poolLimits(20, 'session').maxDbConnections;
    expect(total).toBeLessThan(20);
    expect(total).toBeGreaterThan(0);
    expect(poolLimits(1, 'transaction').maxDbConnections).toBeGreaterThanOrEqual(1);
  });

  it('hashes routes independent of order, and changes when anything changes', () => {
    expect(routesHash([route(1), route(2)])).toBe(routesHash([route(2), route(1)]));
    expect(routesHash(routes)).toBe(poolerRoutesHash(routes)); // same function the API uses
    expect(routesHash([route(1), route(2, { maxConnections: 21 })])).not.toBe(routesHash(routes));
    expect(routesHash([])).toBe(routesHash([]));
  });

  it('round-trips files through the tar helper', () => {
    const content = Buffer.from('hello pooler\n');
    const archive = createTar([{ name: 'a.txt', content, mode: 0o600, uid: 70, gid: 70 }]);
    expect(archive.length % 512).toBe(0);
    expect(readFirstTarFile(archive)?.toString()).toBe('hello pooler\n');
  });
});

describe('route validation', () => {
  const ok = { routes: [route(1)] };

  it('accepts a valid list and an empty one', () => {
    expect(poolerRoutesSchema.safeParse(ok).success).toBe(true);
    expect(poolerRoutesSchema.safeParse({ routes: [] }).success).toBe(true);
  });

  it.each([
    ['plaintext instead of a verifier', { scramVerifier: PASSWORD }],
    ['unsafe database name', { databaseName: 'x"; DROP' }],
    ['reserved role', { roleName: 'postgres' }],
    ['backend that is not a PG Pilot container', { backendHost: 'evil.example.com' }],
    ['backend with a path', { backendHost: 'spernix-pg/../x' }],
    ['zero connections', { maxConnections: 0 }],
    ['bad port', { backendPort: 70000 }],
    ['unknown field', { extra: true }],
  ])('rejects %s', (_label, change) => {
    expect(poolerRoutesSchema.safeParse({ routes: [{ ...route(1), ...change }] }).success).toBe(
      false,
    );
  });

  it('rejects duplicate databases or roles and unknown top-level fields', () => {
    expect(poolerRoutesSchema.safeParse({ routes: [route(1), route(1)] }).success).toBe(false);
    expect(
      poolerRoutesSchema.safeParse({ routes: [route(1), route(2, { roleName: 'spx_u_1' })] })
        .success,
    ).toBe(false);
    expect(poolerRoutesSchema.safeParse({ ...ok, other: 1 }).success).toBe(false);
  });
});

describe('pooler container hardening', () => {
  const options = poolerContainerOptions('transaction', 6543, '127.0.0.1', 'spernix-data');

  it('uses a pinned image and the same hardening as Postgres, with no capabilities', () => {
    expect(PGBOUNCER_IMAGE).toMatch(/^edoburu\/pgbouncer:v\d+\.\d+\.\d+-p\d+$/);
    expect(options.Image).toBe(PGBOUNCER_IMAGE);
    const host = options.HostConfig!;
    expect(host.CapDrop).toEqual(['ALL']);
    expect(host.CapAdd).toBeUndefined();
    expect(host.SecurityOpt).toContain('no-new-privileges:true');
    expect(host.RestartPolicy).toEqual({ Name: 'unless-stopped' });
    expect(host.Memory).toBeGreaterThan(0);
    expect(host.PidsLimit).toBeGreaterThan(0);
    expect(host.LogConfig?.Config).toEqual({ 'max-size': '10m', 'max-file': '3' });
    expect(host.NetworkMode).toBe('spernix-data');
    expect(host.PortBindings).toEqual({ '6432/tcp': [{ HostIp: '127.0.0.1', HostPort: '6543' }] });
  });

  it('runs pgbouncer directly rather than through the image entrypoint script', () => {
    expect(options.Entrypoint).toEqual(['/usr/bin/pgbouncer']);
  });
});

describe('pooler endpoints require HMAC', () => {
  const env = validateEnv({
    NODE_ENV: 'test',
    AGENT_SHARED_SECRET: 's'.repeat(40),
    SHARED_PG_SUPERUSER_PASSWORD: 'p'.repeat(32),
    ...STORAGE_TEST_ENV,
  });
  const apply = jest.fn(async () => ({ routesHash: 'h', changed: false }));
  const rotate = jest.fn(async () => undefined);
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule.forRoot(env)] })
      .overrideProvider(PoolerService)
      .useValue({
        apply,
        state: jest.fn(async () => ({ routesHash: null, routeCount: 0, containers: [] })),
      })
      .overrideProvider(InstancesService)
      .useValue({ rotatePassword: rotate })
      .compile();
    app = moduleRef.createNestApplication({ rawBody: true, logger: false });
    await app.init();
  });

  afterAll(async () => app.close());

  const id = '0199a000-0000-7000-8000-000000000001';
  const sign = (method: string, path: string, body = '') =>
    signAgentRequest(env.AGENT_SHARED_SECRET, { method, path, body });

  it.each([
    ['put', '/v1/pooler/routes'],
    ['get', '/v1/pooler/state'],
    ['post', `/v1/instances/${id}/rotate-password`],
  ] as const)('rejects unsigned %s %s', async (method, path) => {
    await request(app.getHttpServer())[method](path).send().expect(401);
  });

  it('rejects a tampered route body', async () => {
    const signedBody = JSON.stringify({ routes: [] });
    await request(app.getHttpServer())
      .put('/v1/pooler/routes')
      .set('content-type', 'application/json')
      .set(sign('PUT', '/v1/pooler/routes', signedBody))
      .send(JSON.stringify({ routes: [route(1)] }))
      .expect(401);
    expect(apply).not.toHaveBeenCalled();
  });

  it('applies signed routes and validates them', async () => {
    const body = JSON.stringify({ routes: [route(1)] });
    await request(app.getHttpServer())
      .put('/v1/pooler/routes')
      .set('content-type', 'application/json')
      .set(sign('PUT', '/v1/pooler/routes', body))
      .send(body)
      .expect(200);
    expect(apply).toHaveBeenCalledTimes(1);

    const bad = JSON.stringify({ routes: [{ ...route(1), scramVerifier: PASSWORD }] });
    const res = await request(app.getHttpServer())
      .put('/v1/pooler/routes')
      .set('content-type', 'application/json')
      .set(sign('PUT', '/v1/pooler/routes', bad))
      .send(bad)
      .expect(400);
    expect(JSON.stringify(res.body)).not.toContain(PASSWORD);
  });

  it('validates the rotate-password body without echoing it', async () => {
    const path = `/v1/instances/${id}/rotate-password`;
    const bad = JSON.stringify({ password: 'short' });
    const res = await request(app.getHttpServer())
      .post(path)
      .set('content-type', 'application/json')
      .set(sign('POST', path, bad))
      .send(bad)
      .expect(400);
    expect(JSON.stringify(res.body)).not.toContain('short');

    const good = JSON.stringify({ password: 'A'.repeat(32) });
    await request(app.getHttpServer())
      .post(path)
      .set('content-type', 'application/json')
      .set(sign('POST', path, good))
      .send(good)
      .expect(200);
    expect(rotate).toHaveBeenCalledWith(id, 'A'.repeat(32));
  });
});
