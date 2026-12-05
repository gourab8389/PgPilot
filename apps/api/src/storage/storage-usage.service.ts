import { projectQuota } from '@pg-pilot/types';
import { Injectable, Logger } from '@nestjs/common';
import { STORAGE_LIMITS } from '@pg-pilot/types';
import { BucketStatus, ProjectStatus } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { BucketUsageDto, OrgStorageProjectDto, StorageUsageDto } from './dto/storage.dto';
import { engineQuota } from './storage-rules';
import { StorageAgent } from './storage-agent';
import { type ProjectStorageContext } from './storage-projects';

const num = (value: bigint | number | null | undefined) =>
  value === null || value === undefined ? 0 : Number(value);

/**
 * Usage accounting and the quota safety net. The engine's counters are refreshed every minute
 * into the cache tables, and every bucket's engine quota is recomputed from them: the smaller of
 * the bucket limit and what is left of the plan total. A project over its plan total therefore
 * cannot write more, even if uploads were signed in parallel.
 */
@Injectable()
export class StorageUsageService {
  private readonly logger = new Logger(StorageUsageService.name);
  /** The quota last pushed to the engine per bucket, to skip calls that change nothing. */
  private readonly applied = new Map<string, number>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly agent: StorageAgent,
  ) {}

  /** Reads the engine's counters for the project's buckets, caches them and re-applies quotas. */
  async refresh(ctx: ProjectStorageContext): Promise<void> {
    const { project, agentUrl, plan } = ctx;
    const buckets = await this.prisma.bucket.findMany({
      where: {
        projectId: project.id,
        status: { in: [BucketStatus.ACTIVE, BucketStatus.DELETING] },
      },
    });
    if (buckets.length === 0) {
      await this.saveTotals(project.id, 0, 0);
      return;
    }
    const usage = await this.agent.usage(
      agentUrl,
      buckets.map((bucket) => bucket.backendName),
    );
    let bytes = 0;
    let objects = 0;
    const measured = new Map<string, number>();
    for (const bucket of buckets) {
      const counters = usage[bucket.backendName];
      if (!counters) {
        measured.set(bucket.id, num(bucket.bytesUsed));
        bytes += num(bucket.bytesUsed);
        objects += bucket.objectCount;
        continue;
      }
      measured.set(bucket.id, counters.bytes);
      bytes += counters.bytes;
      objects += counters.objects;
      await this.prisma.bucket.update({
        where: { id: bucket.id },
        data: { bytesUsed: counters.bytes, objectCount: counters.objects },
      });
    }
    await this.saveTotals(project.id, bytes, objects);

    for (const bucket of buckets) {
      if (bucket.status !== BucketStatus.ACTIVE) continue;
      const quota = engineQuota({
        limitBytes: bucket.sizeLimitBytes === null ? null : Number(bucket.sizeLimitBytes),
        planTotalBytes: plan.totalBytes,
        otherBucketsBytes: bytes - (measured.get(bucket.id) ?? 0),
      });
      if (this.applied.get(bucket.id) === quota) continue;
      try {
        await this.agent.setQuota(agentUrl, bucket.backendName, quota);
        this.applied.set(bucket.id, quota);
      } catch (error) {
        this.logger.warn(
          `Could not set the quota of bucket ${bucket.id}: ${(error as Error).name}`,
        );
      }
    }
  }

  /** The quota the engine should enforce for a bucket right now (used when creating or updating). */
  async quotaFor(
    ctx: ProjectStorageContext,
    bucket: { id: string; sizeLimitBytes: bigint | null },
  ): Promise<number> {
    const others = await this.prisma.bucket.aggregate({
      where: {
        projectId: ctx.project.id,
        id: { not: bucket.id },
        status: { in: [BucketStatus.ACTIVE, BucketStatus.DELETING] },
      },
      _sum: { bytesUsed: true },
    });
    const quota = engineQuota({
      limitBytes: bucket.sizeLimitBytes === null ? null : Number(bucket.sizeLimitBytes),
      planTotalBytes: ctx.plan.totalBytes,
      otherBucketsBytes: num(others._sum.bytesUsed),
    });
    this.applied.set(bucket.id, quota);
    return quota;
  }

  forget(bucketId: string): void {
    this.applied.delete(bucketId);
  }

  /** Every project that has buckets. Failures of one project do not stop the others. */
  async refreshAll(): Promise<void> {
    const projects = await this.prisma.project.findMany({
      where: {
        status: ProjectStatus.ACTIVE,
        deletedAt: null,
        buckets: { some: { status: { in: [BucketStatus.ACTIVE, BucketStatus.DELETING] } } },
      },
      include: { instance: { include: { node: true } } },
    });
    for (const project of projects) {
      if (!project.instance) continue;
      try {
        await this.refresh({
          project,
          agentUrl: project.instance.node.agentUrl,
          plan: {
            ...STORAGE_LIMITS[project.tier],
            totalBytes: projectQuota(project.tier, project.extraQuotaGb).fileLimitBytes,
          },
        });
      } catch (error) {
        this.logger.warn(`Usage refresh of project ${project.id} failed: ${(error as Error).name}`);
      }
    }
  }

  private saveTotals(projectId: string, bytes: number, objects: number) {
    return this.prisma.projectStorageUsage.upsert({
      where: { projectId },
      create: { projectId, bytesUsed: bytes, objectCount: objects, refreshedAt: new Date() },
      update: { bytesUsed: bytes, objectCount: objects, refreshedAt: new Date() },
    });
  }

  /** Fresh numbers for one project (refreshes the cache first). */
  async usage(ctx: ProjectStorageContext): Promise<Omit<StorageUsageDto, 'endpoint' | 'region'>> {
    await this.refresh(ctx);
    const [buckets, totals] = await Promise.all([
      this.prisma.bucket.findMany({
        where: { projectId: ctx.project.id, status: BucketStatus.ACTIVE },
        orderBy: { name: 'asc' },
      }),
      this.prisma.projectStorageUsage.findUnique({ where: { projectId: ctx.project.id } }),
    ]);
    return {
      bytesUsed: num(totals?.bytesUsed),
      objectCount: totals?.objectCount ?? 0,
      limitBytes: ctx.plan.totalBytes,
      bucketCount: buckets.length,
      maxBuckets: ctx.plan.maxBuckets,
      refreshedAt: totals?.refreshedAt ?? new Date(),
      buckets: buckets.map((bucket): BucketUsageDto => ({
        id: bucket.id,
        name: bucket.name,
        bytesUsed: num(bucket.bytesUsed),
        objectCount: bucket.objectCount,
        limitBytes: bucket.sizeLimitBytes === null ? null : Number(bucket.sizeLimitBytes),
      })),
    };
  }

  /** Cross-project overview for an organization, from the cache. */
  async overview(orgId: string): Promise<OrgStorageProjectDto[]> {
    const projects = await this.prisma.project.findMany({
      where: { organizationId: orgId, deletedAt: null, status: { not: ProjectStatus.DELETED } },
      include: {
        storageUsage: true,
        _count: { select: { buckets: { where: { status: BucketStatus.ACTIVE } } } },
      },
      orderBy: { name: 'asc' },
    });
    return projects.map((project) => ({
      projectId: project.id,
      name: project.name,
      slug: project.slug,
      tier: project.tier,
      bytesUsed: num(project.storageUsage?.bytesUsed),
      objectCount: project.storageUsage?.objectCount ?? 0,
      limitBytes: projectQuota(project.tier, project.extraQuotaGb).fileLimitBytes,
      bucketCount: project._count.buckets,
      maxBuckets: STORAGE_LIMITS[project.tier].maxBuckets,
    }));
  }
}
