/**
 * Runs against the dev infrastructure: start it with `pnpm infra:up` and make sure
 * apps/api/.env exists (copy apps/api/.env.example).
 */
import { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { createE2eApp } from './support/e2e-app';

describe('Health (e2e)', () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    ({ app } = await createE2eApp());
  });

  afterAll(async () => {
    await app?.close();
  });

  it('GET /health returns the liveness payload with a request id', async () => {
    const res = await request(app.getHttpServer()).get('/health').expect(200);

    expect(res.body).toEqual({ status: 'ok', service: 'spernix-api' });
    expect(res.headers['x-request-id']).toEqual(expect.any(String));
  });

  it('GET /health/ready reports Postgres and Redis as up', async () => {
    const res = await request(app.getHttpServer()).get('/health/ready').expect(200);

    expect(res.body.status).toBe('ok');
    expect(res.body.details.database.status).toBe('up');
    expect(res.body.details.redis.status).toBe('up');
  });
});
