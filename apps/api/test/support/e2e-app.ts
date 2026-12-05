import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { Redis } from 'ioredis';
import { Response } from 'supertest';
import { AgentClient } from '../../src/agent/agent-client';
import { AppModule } from '../../src/app.module';
import { LOGIN_ATTEMPTS_KEY_PREFIX } from '../../src/auth/login-attempts.service';
import { BackupJobs } from '../../src/backups/backup-jobs.service';
import { BACKUPS_OPTIONS } from '../../src/backups/backups.constants';
import { BackupsWorker } from '../../src/backups/backups.worker';
import { Env } from '../../src/config/env.schema';
import { configureApp } from '../../src/configure-app';
import { MailService } from '../../src/mail/mail.service';
import { LOCAL_NODE_NAME } from '../../src/nodes/nodes.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { PROVISIONING_OPTIONS } from '../../src/provisioning/provisioning.constants';
import { ProvisioningService } from '../../src/provisioning/provisioning.service';
import { ProvisioningWorker } from '../../src/provisioning/provisioning.worker';
import { REDIS } from '../../src/redis/redis.module';
import { THROTTLER_KEY_PREFIX } from '../../src/throttling/redis-throttler.storage';
import { StorageAgent } from '../../src/storage/storage-agent';
import { STORAGE_OPTIONS } from '../../src/storage/storage.queue';
import { StorageWorker } from '../../src/storage/storage.worker';
import { DataApiAgent } from '../../src/dataapi/dataapi-agent';
import { FakeAgentClient } from './fake-agent-client';
import { FakeDataApiAgent } from './fake-dataapi-agent';
import { FakeStorageAgent } from './fake-storage-agent';
import { InMemoryMailService } from './in-memory-mail.service';

/** An allowed CORS origin, sent with cookie-authenticated requests to pass the CSRF check. */
export const ORIGIN = 'http://localhost:3000';

const E2E_QUEUE_PREFIX = 'spernix-e2e-';

export type Jar = Record<string, string>;

/** Parses Set-Cookie headers into name -> { value, attributes }. */
export function setCookies(res: Response): Record<string, { value: string; attributes: string }> {
  const header = res.headers['set-cookie'] as unknown as string[] | undefined;
  return Object.fromEntries(
    (header ?? []).map((cookie) => {
      const [pair = '', ...attributes] = cookie.split(';').map((part) => part.trim());
      const index = pair.indexOf('=');
      return [
        pair.slice(0, index),
        { value: pair.slice(index + 1), attributes: attributes.join('; ') },
      ];
    }),
  );
}

export function jarFrom(res: Response): Jar {
  return Object.fromEntries(Object.entries(setCookies(res)).map(([name, c]) => [name, c.value]));
}

export function cookieHeader(jar: Jar): string {
  return Object.entries(jar)
    .map(([name, value]) => `${name}=${value}`)
    .join('; ');
}

async function deleteKeys(redis: Redis, pattern: string): Promise<void> {
  let cursor = '0';
  do {
    const [next, keys] = await redis.scan(cursor, 'MATCH', pattern, 'COUNT', 500);
    if (keys.length) await redis.del(...keys);
    cursor = next;
  } while (cursor !== '0');
}

/**
 * Boots the full AppModule against the dev infrastructure with MailService replaced by an
 * in-memory spy, and clears rate-limit and lockout counters so every run starts clean.
 */
export async function createE2eApp(): Promise<{
  app: NestExpressApplication;
  mail: InMemoryMailService;
  agent: FakeAgentClient;
  storage: FakeStorageAgent;
  dataApi: FakeDataApiAgent;
}> {
  const agent = new FakeAgentClient();
  const storage = new FakeStorageAgent();
  const dataApi = new FakeDataApiAgent();
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(MailService)
    .useFactory({
      factory: (config: ConfigService<Env, true>) => new InMemoryMailService(config),
      inject: [ConfigService],
    })
    .overrideProvider(AgentClient)
    .useValue(agent)
    // Own Redis prefix per app (suites never share jobs) and no reconciler, so a dev API on
    // the same Redis and database is unaffected.
    .overrideProvider(PROVISIONING_OPTIONS)
    .useValue({ prefix: `${E2E_QUEUE_PREFIX}${randomUUID()}`, scheduleReconciler: false })
    .overrideProvider(DataApiAgent)
    .useValue(dataApi)
    .overrideProvider(StorageAgent)
    .useValue(storage)
    .overrideProvider(STORAGE_OPTIONS)
    .useValue({ prefix: `${E2E_QUEUE_PREFIX}${randomUUID()}`, scheduleRepeatables: false })
    .overrideProvider(BACKUPS_OPTIONS)
    .useValue({ prefix: `${E2E_QUEUE_PREFIX}${randomUUID()}`, scheduleRepeatables: false })
    .compile();

  // Queues of earlier e2e apps, removed before this app starts its own (suites run in band).
  const redis = moduleRef.get<Redis>(REDIS);
  await deleteKeys(redis, `${E2E_QUEUE_PREFIX}*`);

  const app = moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true });
  configureApp(app);
  await app.init();
  // Poll the fake agent quickly.
  Object.assign(app.get(BackupJobs), { pollMs: 20, busyRetryMs: 20 });

  await deleteKeys(redis, `${THROTTLER_KEY_PREFIX}*`);
  await deleteKeys(redis, `${LOGIN_ATTEMPTS_KEY_PREFIX}*`);
  // The fake agent is always reachable; a dev reconciler may have marked the node OFFLINE
  // while the real agent was down.
  await app
    .get(PrismaService)
    .node.updateMany({ where: { name: LOCAL_NODE_NAME }, data: { status: 'ONLINE' } });

  // On close, first stop the worker (waiting for running jobs), then forget every instance
  // the fake agent "created" so test runs never use up the dev node's capacity.
  const close = app.close.bind(app);
  const startedAt = new Date(Date.now() - 1000);
  app.close = async () => {
    await app.get(ProvisioningWorker).onApplicationShutdown();
    await app.get(BackupsWorker).onApplicationShutdown();
    await app.get(StorageWorker).onApplicationShutdown();
    agent.unreachable = false;
    for (const op of Object.keys(agent.failures))
      delete agent.failures[op as keyof typeof agent.failures];
    storage.failNext = null;
    dataApi.failNext = null;
    try {
      await deprovisionProjectsOf(app, startedAt, [
        ...(app.get(MailService) as InMemoryMailService).recipients,
      ]);
    } finally {
      await close();
    }
  };

  return { app, mail: app.get(MailService), agent, storage, dataApi };
}

/**
 * Every project this suite created goes through the normal deprovision flow (storage and Data API
 * cleanup, route sync, instance removal; the agents are fakes because no real instance ever
 * existed). Scope by users created by this app, including projects without an instance.
 */
async function deprovisionProjectsOf(
  app: NestExpressApplication,
  since: Date,
  recipients: string[],
): Promise<void> {
  const prisma = app.get(PrismaService);
  const provisioning = app.get(ProvisioningService);
  const projects = await prisma.project.findMany({
    where: {
      createdAt: { gte: since },
      deletedAt: null,
      createdBy: { createdAt: { gte: since }, email: { in: recipients } },
    },
    select: { id: true },
  });
  for (const { id } of projects) {
    await prisma.project.update({ where: { id }, data: { status: 'DELETING' } });
    await provisioning.deprovision(id, { attemptsMade: 0, maxAttempts: 1 });
  }
  const remaining = await prisma.project.count({
    where: { id: { in: projects.map(({ id }) => id) }, deletedAt: null },
  });
  if (remaining !== 0) throw new Error(`e2e teardown left ${remaining} live projects`);
  console.log(
    `e2e teardown: ${projects.length} projects deprovisioned; 0 live projects remain from this app`,
  );
}

/** Polls until the check returns a value other than undefined (background jobs finish async). */
export async function eventually<T>(
  check: () => Promise<T | undefined>,
  timeoutMs = 15_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error('Condition not met in time');
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
