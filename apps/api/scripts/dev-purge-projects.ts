/**
 * DEVELOPMENT ONLY. Deletes projects through the normal deprovision flow (the agent removes the
 * database, buckets and keys), and removes the metadata rows of projects whose instance the
 * agent no longer has (MISSING) or that never got one.
 *
 *   pnpm dev:purge-projects --yes [--org=<slug>]
 *
 * Refuses to run when NODE_ENV=production. The agent must be running. Never remove
 * agent-managed containers or volumes by hand: go through this script instead.
 */
import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { AgentClient, AgentRequestError } from '../src/agent/agent-client';
import { ProjectStatus } from '../src/generated/prisma/client';
import { PrismaService } from '../src/prisma/prisma.service';
import { ProjectStateService } from '../src/provisioning/project-state.service';
import { ProvisioningQueue } from '../src/provisioning/provisioning.queue';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function main(): Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('dev:purge-projects is a development helper and refuses to run in production.');
  }
  if (!process.argv.includes('--yes')) {
    throw new Error('This deletes projects and their databases. Run again with --yes to confirm.');
  }
  const orgSlug = process.argv.find((arg) => arg.startsWith('--org='))?.slice(6);

  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
  try {
    const prisma = app.get(PrismaService);
    const agent = app.get(AgentClient);
    const state = app.get(ProjectStateService);
    const queue = app.get(ProvisioningQueue);

    const projects = await prisma.project.findMany({
      where: {
        status: { not: ProjectStatus.DELETED },
        ...(orgSlug ? { organization: { slug: orgSlug } } : {}),
      },
      include: { instance: { include: { node: true } } },
    });
    console.log(`Projects to purge: ${projects.length}`);

    let removedRows = 0;
    const deprovisioned: string[] = [];
    for (const project of projects) {
      let missing = !project.instance;
      if (project.instance) {
        try {
          const found = await agent.getInstance(project.instance.node.agentUrl, project.instance.id);
          missing = found.status === 'MISSING';
        } catch (error) {
          if (error instanceof AgentRequestError && error.failure !== 'rejected') {
            throw new Error('The agent is not reachable. Start it, then run this again.');
          }
          throw error;
        }
      }
      if (missing) {
        await prisma.project.delete({ where: { id: project.id } });
        removedRows++;
        continue;
      }
      await state.transition(project.id, ProjectStatus.DELETING, {
        statusMessage: 'Deleting (dev purge)',
      });
      await queue.enqueueSafely('deprovision', project.id);
      deprovisioned.push(project.id);
    }
    console.log(`Metadata rows removed (instance missing or never created): ${removedRows}`);
    console.log(`Deleting through the normal flow: ${deprovisioned.length}`);

    const deadline = Date.now() + 20 * 60_000;
    while (deprovisioned.length > 0 && Date.now() < deadline) {
      const left = await prisma.project.count({
        where: { id: { in: deprovisioned }, status: { not: ProjectStatus.DELETED } },
      });
      if (left === 0) break;
      await sleep(3000);
    }
    const remaining = await prisma.project.count({
      where: { status: { not: ProjectStatus.DELETED }, ...(orgSlug ? { organization: { slug: orgSlug } } : {}) },
    });
    console.log(`Projects remaining (not DELETED): ${remaining}`);
  } finally {
    await app.close();
  }
}

main().catch((error: Error) => {
  console.error(error.message);
  process.exit(1);
});
