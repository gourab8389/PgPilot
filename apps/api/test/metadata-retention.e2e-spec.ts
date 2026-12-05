import request from 'supertest';
import { createE2eApp, ORIGIN } from './support/e2e-app';
import { PrismaService } from '../src/prisma/prisma.service';
import { MetadataRetentionService } from '../src/projects/metadata-retention.service';
import { generateProjectRef } from '../src/projects/project-ref';

it('purges only old deprovisioned metadata, supports dry-run, and cascades related rows', async () => {
  const { app } = await createE2eApp();
  const prisma = app.get(PrismaService);
  try {
    const signup = await request(app.getHttpServer()).post('/v1/auth/signup').set('Origin', ORIGIN)
      .send({ name: 'Retention', email: `retention-${Date.now()}@example.com`, password: 'correct horse battery' }).expect(201);
    const org = await prisma.organization.findFirstOrThrow({ where: { createdById: signup.body.id } });
    const create = (name: string, deletedAt: Date | null, status: 'DELETED' | 'ACTIVE' = 'DELETED') => prisma.project.create({ data: {
      organizationId: org.id, createdById: signup.body.id, name, slug: `${name}-${Date.now()}`, ref: generateProjectRef(),
      tier: 'STARTER', environment: 'DEVELOPMENT', status, deletedAt,
    } });
    const old = await create('old', new Date('1990-01-01'));
    const recent = await create('recent', new Date());
    const live = await create('live', null, 'ACTIVE');
    const protectedProject = await create('protected', new Date('1990-01-01'));
    await prisma.projectDataApi.create({ data: { projectId: old.id } });
    await prisma.bucket.create({ data: { projectId: protectedProject.id, name: 'keep', backendName: `spx-${protectedProject.ref}-12345678` } });
    const service = app.get(MetadataRetentionService);
    const preview = await service.purge({ dryRun: true });
    expect(preview.removed).toBe(0);
    expect(await prisma.project.findUnique({ where: { id: old.id } })).not.toBeNull();
    await service.purge({ dryRun: false });
    expect(await prisma.project.findUnique({ where: { id: old.id } })).toBeNull();
    expect(await prisma.projectDataApi.count({ where: { projectId: old.id } })).toBe(0);
    expect(await prisma.project.count({ where: { id: { in: [recent.id, live.id, protectedProject.id] } } })).toBe(3);
  } finally { await app.close(); }
}, 30000);
