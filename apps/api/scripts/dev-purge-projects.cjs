/* eslint-disable @typescript-eslint/no-require-imports */
/** DEVELOPMENT ONLY. Confirmed engine cleanup through the normal deprovision services.
 * Also repairs old DELETED fixtures that still retain instance/storage metadata.
 * Never hard-deletes metadata before physical cleanup; normal retention owns that.
 * pnpm dev:purge-projects --yes [--org=<slug>]
 */
require('dotenv/config');
const { NestFactory } = require('@nestjs/core');
const { AppModule } = require('../dist/app.module');
const { PrismaService } = require('../dist/prisma/prisma.service');
const { ProjectStateService } = require('../dist/provisioning/project-state.service');
const { ProvisioningService } = require('../dist/provisioning/provisioning.service');
const { BucketsService } = require('../dist/storage/buckets.service');

async function main() {
  if (process.env.NODE_ENV === 'production')
    throw new Error('dev:purge-projects refuses to run in production.');
  if (!process.argv.includes('--yes'))
    throw new Error('This deletes projects and their databases. Run again with --yes to confirm.');
  const orgSlug = process.argv.find((arg) => arg.startsWith('--org='))?.slice(6);
  const scope = orgSlug ? { organization: { slug: orgSlug } } : {};
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
  try {
    const prisma = app.get(PrismaService),
      state = app.get(ProjectStateService);
    const provisioning = app.get(ProvisioningService),
      storage = app.get(BucketsService);
    const stale = {
      OR: [
        { instance: { isNot: null } },
        { buckets: { some: { status: { not: 'DELETED' } } } },
        { storageKeys: { some: { revokedAt: null } } },
      ],
    };
    const projects = await prisma.project.findMany({
      where: { ...scope, OR: [{ status: { not: 'DELETED' } }, stale] },
      include: {
        instance: { include: { node: true } },
        _count: {
          select: {
            buckets: { where: { status: { not: 'DELETED' } } },
            storageKeys: { where: { revokedAt: null } },
          },
        },
      },
    });
    const nodes = await prisma.node.findMany();
    console.log(`Projects to purge or repair: ${projects.length}`);
    let repaired = 0,
      invalidFixtureKeys = 0;
    for (const project of projects) {
      if (project.status === 'DELETED') {
        const keys = await prisma.storageKey.findMany({
          where: { projectId: project.id, revokedAt: null },
          select: { id: true, accessKeyId: true },
        });
        const invalid = keys.filter((key) => !/^GK[0-9a-f]{24}$/.test(key.accessKeyId));
        // These old fake-agent fixture identifiers cannot address a Garage key:
        // the agent rejects their syntax before contacting the engine. Keep the
        // row, mark it revoked, and never weaken the agent's input validation.
        if (invalid.length) {
          await prisma.storageKey.updateMany({
            where: { id: { in: invalid.map((key) => key.id) } },
            data: { revokedAt: new Date() },
          });
          invalidFixtureKeys += invalid.length;
        }
      }
      // A missing instance never proves that storage has gone away. On a single-node
      // dev installation the only registered node is unambiguous; otherwise stop.
      if (!project.instance && (project._count.buckets || project._count.storageKeys)) {
        if (nodes.length !== 1)
          throw new Error(
            'Cannot locate orphan storage on a multi-node installation; no metadata was removed.',
          );
        await storage.removeAllForProject({ ...project, instance: { node: nodes[0] } });
      }
      const wasDeleted = project.status === 'DELETED';
      if (wasDeleted && !project.instance) {
        repaired++;
        continue;
      }
      if (wasDeleted) {
        // Dev-only corrective transition, never exposed by the project API. The
        // existing deprovision service confirms cleanup before returning DELETED.
        await prisma.project.update({
          where: { id: project.id },
          data: { status: 'DELETING', statusMessage: 'Repairing stale dev resources' },
        });
      } else if (project.status !== 'DELETING') {
        await state.transition(project.id, 'DELETING', { statusMessage: 'Deleting (dev purge)' });
      }
      await provisioning.deprovision(project.id, { attemptsMade: 0, maxAttempts: 1 });
      if (wasDeleted && project.deletedAt)
        await prisma.project.update({
          where: { id: project.id },
          data: { deletedAt: project.deletedAt },
        });
      if (wasDeleted) repaired++;
    }
    const remaining = await prisma.project.count({
      where: { ...scope, status: { not: 'DELETED' } },
    });
    const resources = await prisma.project.count({ where: { ...scope, ...stale } });
    console.log(`Invalid old fake-agent key identifiers marked revoked: ${invalidFixtureKeys}`);
    console.log(`Old deleted projects repaired through agent-confirmed cleanup: ${repaired}`);
    console.log(`Projects remaining (not DELETED): ${remaining}`);
    console.log(`Projects with live instance/storage metadata: ${resources}`);
    console.log('Soft-deleted metadata retained for the configured safe retention job.');
    if (remaining || resources)
      throw new Error('Purge did not finish; metadata was retained for safe retry.');
  } finally {
    await app.close();
  }
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
