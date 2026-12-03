import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AGENT_SIGNATURE_HEADER, AGENT_TIMESTAMP_HEADER } from '@pg-pilot/types';
import { signAgentRequest } from '@pg-pilot/types/agent-signing';
import request from 'supertest';
import { AppModule } from '../app.module';
import { validateEnv } from '../config/env';
import { STORAGE_TEST_ENV } from '../config/test-env';
import { InstancesService } from '../instances/instances.service';
import { QueryService } from '../query/query.service';
import { AgentError } from '../common/agent-error';

const SECRET = 's'.repeat(40);
const fakeQueries = {
  structured: jest.fn(async (): Promise<unknown> => {
    throw AgentError.notFound('Import target unavailable');
  }),
};
const ID = '0199a000-0000-7000-8000-000000000001';

const env = validateEnv({
  NODE_ENV: 'test',
  AGENT_SHARED_SECRET: SECRET,
  SHARED_PG_SUPERUSER_PASSWORD: 'p'.repeat(32),
  ...STORAGE_TEST_ENV,
});

const fakeInstances = {
  capacity: jest.fn(async () => ({ dockerReachable: true, containersRunning: 0, portsFree: 1000 })),
  status: jest.fn(async () => ({ status: 'MISSING' })),
  ensure: jest.fn(async () => ({ status: 'RUNNING', host: '127.0.0.1', port: 55001 })),
};

const SPEC = {
  kind: 'SHARED_DATABASE',
  postgresVersion: '17',
  databaseName: 'spx_db_0011aabb',
  roleName: 'spx_u_0011aabb',
  password: 'A'.repeat(32),
  cpuLimit: 0.5,
  memoryLimitMb: 512,
  maxConnections: 20,
};

describe('HMAC request signing (agent)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule.forRoot(env)] })
      .overrideProvider(InstancesService)
      .useValue(fakeInstances)
      .overrideProvider(QueryService)
      .useValue(fakeQueries)
      .compile();
    app = moduleRef.createNestApplication({ rawBody: true, logger: false });
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  const signed = (method: string, path: string, body = '', secret = SECRET, nowMs?: number) =>
    signAgentRequest(secret, { method, path, body }, nowMs);

  it('routes row exports to the streaming handler rather than a generic row action', async () => {
    fakeQueries.structured.mockResolvedValueOnce(0);
    const path = `/v1/instances/${ID}/tables/rows/export`;
    const payload = JSON.stringify({
      session: {
        database: SPEC.databaseName,
        role: SPEC.roleName,
        password: SPEC.password,
        mode: 'read',
        queryId: ID,
        timeoutMs: 1000,
        maxRows: 100,
        maxBytes: 1024,
      },
      input: { schema: 'public', table: 'items', format: 'csv' },
    });
    await request(app.getHttpServer())
      .post(path)
      .set('content-type', 'application/json')
      .set(signed('POST', path, payload))
      .send(payload)
      .expect(200)
      .expect('content-type', /text\/csv/);
  });

  it('binds framed import metadata to its exact path and rejects metadata tampering', async () => {
    const path = `/v1/instances/${ID}/tables/import/run`;
    const metadata = Buffer.from(
      JSON.stringify({
        session: {
          database: SPEC.databaseName,
          role: SPEC.roleName,
          password: SPEC.password,
          mode: 'write',
          queryId: ID,
          timeoutMs: 1000,
          maxRows: 100,
          maxBytes: 1024,
        },
        input: {
          schema: 'public',
          table: 'items',
          format: 'csv',
          mapping: { id: 'id' },
          conflict: 'insert',
          bytes: 1,
        },
      }),
    ).toString('base64url');
    await request(app.getHttpServer())
      .post(path)
      .set('content-type', 'application/x-spernix-table-stream')
      .set('x-spernix-table-metadata', metadata)
      .set(signed('POST', path, metadata))
      .send(Buffer.from('x'))
      .expect(404);
    await request(app.getHttpServer())
      .post(path)
      .set('content-type', 'application/x-spernix-table-stream')
      .set('x-spernix-table-metadata', metadata + 'A')
      .set(signed('POST', path, metadata))
      .send(Buffer.from('x'))
      .expect(401);
    await request(app.getHttpServer())
      .post(path)
      .set('content-type', 'application/octet-stream')
      .set('x-spernix-table-metadata', metadata)
      .set(signed('POST', path, metadata))
      .send(Buffer.from('x'))
      .expect(401);
  });

  it('leaves GET /health open and says nothing about the host', async () => {
    const res = await request(app.getHttpServer()).get('/health').expect(200);
    expect(res.body).toEqual({ status: 'ok' });
  });

  it('accepts a valid signature', async () => {
    const res = await request(app.getHttpServer())
      .get('/v1/capacity')
      .set(signed('GET', '/v1/capacity'))
      .expect(200);
    expect(res.body.dockerReachable).toBe(true);
  });

  it('signs the body: a valid PUT passes, a tampered body is rejected', async () => {
    const body = JSON.stringify(SPEC);
    await request(app.getHttpServer())
      .put(`/v1/instances/${ID}`)
      .set('content-type', 'application/json')
      .set(signed('PUT', `/v1/instances/${ID}`, body))
      .send(body)
      .expect(200);

    const tampered = JSON.stringify({ ...SPEC, maxConnections: 999 });
    const res = await request(app.getHttpServer())
      .put(`/v1/instances/${ID}`)
      .set('content-type', 'application/json')
      .set(signed('PUT', `/v1/instances/${ID}`, body))
      .send(tampered)
      .expect(401);
    expect(res.body).toEqual({ error: 'unauthorized', message: 'Invalid signature' });
  });

  it('rejects a signature for another path, method or secret', async () => {
    const server = app.getHttpServer();
    await request(server)
      .get('/v1/capacity')
      .set(signed('GET', `/v1/instances/${ID}`))
      .expect(401);
    await request(server).get('/v1/capacity').set(signed('POST', '/v1/capacity')).expect(401);
    await request(server)
      .get('/v1/capacity')
      .set(signed('GET', '/v1/capacity', '', 'x'.repeat(40)))
      .expect(401);
  });

  it('rejects missing, malformed and expired timestamps', async () => {
    const server = app.getHttpServer();
    expect((await request(server).get('/v1/capacity').expect(401)).body.message).toMatch(/Missing/);
    await request(server)
      .get('/v1/capacity')
      .set({ [AGENT_TIMESTAMP_HEADER]: 'yesterday', [AGENT_SIGNATURE_HEADER]: 'f'.repeat(64) })
      .expect(401);
    const old = signed('GET', '/v1/capacity', '', SECRET, Date.now() - 61_000);
    expect((await request(server).get('/v1/capacity').set(old).expect(401)).body.message).toMatch(
      /outside the accepted window/,
    );
    // Leave room for HTTP scheduling and second-rounded signatures on a busy test host.
    const future = signed('GET', '/v1/capacity', '', SECRET, Date.now() + 120_000);
    await request(server).get('/v1/capacity').set(future).expect(401);
  });

  it('rejects a replayed request', async () => {
    const headers = signed('GET', `/v1/instances/${ID}`);
    await request(app.getHttpServer()).get(`/v1/instances/${ID}`).set(headers).expect(200);
    const res = await request(app.getHttpServer())
      .get(`/v1/instances/${ID}`)
      .set(headers)
      .expect(401);
    expect(res.body.message).toMatch(/already used/);
  });

  it('accepts two identical calls in the same second because each carries its own nonce', async () => {
    const now = Date.now();
    const first = signed('GET', `/v1/instances/${ID}`, '', SECRET, now);
    const second = signed('GET', `/v1/instances/${ID}`, '', SECRET, now);
    expect(first['x-spx-nonce']).not.toBe(second['x-spx-nonce']);
    await request(app.getHttpServer()).get(`/v1/instances/${ID}`).set(first).expect(200);
    await request(app.getHttpServer()).get(`/v1/instances/${ID}`).set(second).expect(200);
  });

  it('rejects a signature whose nonce was swapped', async () => {
    const headers = signed('GET', '/v1/capacity');
    await request(app.getHttpServer())
      .get('/v1/capacity')
      .set({ ...headers, 'x-spx-nonce': 'AAAAAAAAAAAAAAAA' })
      .expect(401);
  });

  it('validates bodies without echoing the rejected values', async () => {
    const body = JSON.stringify({
      ...SPEC,
      databaseName: 'x"; DROP DATABASE postgres; --',
      password: 'short-secret',
    });
    const res = await request(app.getHttpServer())
      .put(`/v1/instances/${ID}`)
      .set('content-type', 'application/json')
      .set(signed('PUT', `/v1/instances/${ID}`, body))
      .send(body)
      .expect(400);
    expect(res.body.error).toBe('validation_failed');
    expect(res.body.message).toMatch(/databaseName/);
    expect(res.body.message).toMatch(/password/);
    expect(JSON.stringify(res.body)).not.toContain('short-secret');
    expect(JSON.stringify(res.body)).not.toContain('DROP');
  });

  it('validates the instance id', async () => {
    await request(app.getHttpServer())
      .get('/v1/instances/..%2F..%2Fetc')
      .set(signed('GET', '/v1/instances/..%2F..%2Fetc'))
      .expect(400);
  });
});
