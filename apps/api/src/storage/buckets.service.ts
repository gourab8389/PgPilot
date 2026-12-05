import { projectQuota } from '@pg-pilot/types';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomBytes } from 'node:crypto';
import { STORAGE, STORAGE_LIMITS } from '@pg-pilot/types';
import { AuditService, type AuditAction } from '../audit/audit.service';
import type { RequestContext } from '../auth/auth.types';
import type { Env } from '../config/env.schema';
import { setProjectStorageCleanup } from '../provisioning/project-storage-hook';
import { BucketStatus, type Bucket } from '../generated/prisma/client';
import type { OrgContext } from '../orgs/rbac/org-context';
import { PrismaService } from '../prisma/prisma.service';
import { isUniqueViolation } from '../prisma/transactions';
import { BucketDto, CreateBucketDto, DeleteBucketDto, UpdateBucketDto } from './dto/storage.dto';
import { StorageAgent } from './storage-agent';
import {
  StorageProjects,
  type ProjectStorageContext,
  type StorageProject,
} from './storage-projects';
import { StorageQueue } from './storage.queue';
import { StorageUsageService } from './storage-usage.service';

function toBucketDto(bucket: Bucket, publicUrl: string | null): BucketDto {
  return {
    id: bucket.id,
    name: bucket.name,
    s3Name: bucket.backendName,
    public: bucket.public,
    sizeLimitBytes: bucket.sizeLimitBytes === null ? null : Number(bucket.sizeLimitBytes),
    allowedMimeTypes: bucket.allowedMimeTypes,
    maxFileSizeBytes: bucket.maxFileSizeBytes === null ? null : Number(bucket.maxFileSizeBytes),
    status: bucket.status,
    bytesUsed: Number(bucket.bytesUsed),
    objectCount: bucket.objectCount,
    publicUrl,
    createdAt: bucket.createdAt,
    updatedAt: bucket.updatedAt,
  };
}

@Injectable()
export class BucketsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(BucketsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly agent: StorageAgent,
    private readonly projects: StorageProjects,
    private readonly usage: StorageUsageService,
    private readonly audit: AuditService,
    private readonly config: ConfigService<Env, true>,
    private readonly queue: StorageQueue,
  ) {}

  publicBaseUrl(projectRef: string, bucketName: string): string {
    const domain = this.config.get('GATEWAY_BASE_DOMAIN', { infer: true });
    return `https://${projectRef}.${domain}/storage/v1/object/public/${bucketName}`;
  }

  private describeBucket(bucket: Bucket, projectRef: string): BucketDto {
    return toBucketDto(bucket, bucket.public ? this.publicBaseUrl(projectRef, bucket.name) : null);
  }

  onModuleInit(): void {
    setProjectStorageCleanup(async (projectId) => {
      const project = await this.prisma.project.findUnique({
        where: { id: projectId },
        include: { instance: { include: { node: true } } },
      });
      if (project) await this.removeAllForProject(project);
    });
  }

  onModuleDestroy(): void {
    setProjectStorageCleanup(null);
  }

  /** A bucket of the project by id or name; DELETED buckets do not exist for callers. */
  async find(projectId: string, ref: string, statuses: BucketStatus[] = [BucketStatus.ACTIVE]) {
    const isId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(ref);
    const bucket = await this.prisma.bucket.findFirst({
      where: {
        projectId,
        status: { in: statuses },
        ...(isId ? { id: ref.toLowerCase() } : { name: ref.toLowerCase() }),
      },
    });
    if (!bucket) throw new NotFoundException('Bucket not found');
    return bucket;
  }

  async list(orgId: string, projectRef: string): Promise<BucketDto[]> {
    const project = await this.projects.find(orgId, projectRef);
    const rows = await this.prisma.bucket.findMany({
      where: { projectId: project.id, status: BucketStatus.ACTIVE },
      orderBy: { name: 'asc' },
    });
    return rows.map((row) => this.describeBucket(row, project.ref));
  }

  async get(orgId: string, projectRef: string, bucketRef: string): Promise<BucketDto> {
    const project = await this.projects.find(orgId, projectRef);
    const bucket = await this.find(project.id, bucketRef);
    if (!project.instance)
      throw new ServiceUnavailableException('Cannot verify the current file count');
    const counters = (await this.agent.usage(project.instance.node.agentUrl, [bucket.backendName]))[
      bucket.backendName
    ];
    if (!counters) throw new ServiceUnavailableException('Cannot verify the current file count');
    const current = await this.prisma.bucket.update({
      where: { id: bucket.id },
      data: { bytesUsed: counters.bytes, objectCount: counters.objects },
    });
    return this.describeBucket(current, project.ref);
  }

  async create(
    org: OrgContext,
    userId: string,
    projectRef: string,
    dto: CreateBucketDto,
    ctx: RequestContext,
  ): Promise<BucketDto> {
    const storage = this.projects.context(await this.projects.find(org.id, projectRef));
    const { project, plan } = storage;
    this.validateLimits(storage, dto.sizeLimitBytes ?? null, dto.maxFileSizeBytes ?? null);

    const live = await this.prisma.bucket.count({
      where: {
        projectId: project.id,
        status: { in: [BucketStatus.ACTIVE, BucketStatus.DELETING] },
      },
    });
    if (live >= plan.maxBuckets) {
      throw new ConflictException(
        `This plan allows ${plan.maxBuckets} buckets per project. Delete one first.`,
      );
    }

    let bucket: Bucket;
    try {
      bucket = await this.prisma.bucket.create({
        data: {
          projectId: project.id,
          name: dto.name,
          backendName: `spx-${project.ref}-${randomBytes(4).toString('hex')}`,
          public: dto.public ?? false,
          sizeLimitBytes: dto.sizeLimitBytes ?? null,
          allowedMimeTypes: dto.allowedMimeTypes ?? [],
          maxFileSizeBytes: dto.maxFileSizeBytes ?? null,
          createdById: userId,
          policies: {
            create: ['READ', 'WRITE', 'DELETE', 'LIST'].map((operation) => ({
              operation: operation as 'READ' | 'WRITE' | 'DELETE' | 'LIST',
              rule: 'NONE' as const,
            })),
          },
        },
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictException('A bucket with this name already exists in this project');
      }
      throw error;
    }

    try {
      const quota = await this.usage.quotaFor(storage, bucket);
      await this.agent.createBucket(storage.agentUrl, bucket.backendName, {
        quotaBytes: quota,
        corsOrigins: this.config.get('CORS_ORIGINS', { infer: true }),
      });
      if (bucket.public) await this.agent.setPublic(storage.agentUrl, bucket.backendName, true);
      // Keys that cover the whole project reach the new bucket too.
      const keys = await this.prisma.storageKey.findMany({
        where: { projectId: project.id, scope: 'PROJECT_ALL', revokedAt: null },
      });
      for (const key of keys) {
        await this.agent.grant(storage.agentUrl, key.accessKeyId, {
          bucket: bucket.backendName,
          permission: key.permission,
        });
      }
    } catch (error) {
      // No half-created bucket: the engine either has it fully or the record goes away.
      await this.agent.deleteBucket(storage.agentUrl, bucket.backendName).catch(() => undefined);
      await this.prisma.bucket.delete({ where: { id: bucket.id } });
      this.usage.forget(bucket.id);
      throw error;
    }

    await this.record('bucket.created', org, userId, project, bucket, ctx, {
      public: bucket.public,
    });
    return this.describeBucket(bucket, project.ref);
  }

  async update(
    org: OrgContext,
    userId: string,
    projectRef: string,
    bucketRef: string,
    dto: UpdateBucketDto,
    ctx: RequestContext,
  ): Promise<BucketDto> {
    const storage = this.projects.context(await this.projects.find(org.id, projectRef));
    const existing = await this.find(storage.project.id, bucketRef);
    const sizeLimit =
      dto.sizeLimitBytes === undefined
        ? existing.sizeLimitBytes === null
          ? null
          : Number(existing.sizeLimitBytes)
        : dto.sizeLimitBytes;
    this.validateLimits(storage, sizeLimit, dto.maxFileSizeBytes ?? null);

    const data = {
      ...(dto.public !== undefined ? { public: dto.public } : {}),
      ...(dto.sizeLimitBytes !== undefined ? { sizeLimitBytes: dto.sizeLimitBytes } : {}),
      ...(dto.allowedMimeTypes !== undefined ? { allowedMimeTypes: dto.allowedMimeTypes } : {}),
      ...(dto.maxFileSizeBytes !== undefined ? { maxFileSizeBytes: dto.maxFileSizeBytes } : {}),
    };
    if (Object.keys(data).length === 0) return this.describeBucket(existing, storage.project.ref);

    // The engine first: if it refuses, the record still says what is true.
    if (dto.public !== undefined && dto.public !== existing.public) {
      await this.agent.setPublic(storage.agentUrl, existing.backendName, dto.public);
    }
    const updated = await this.prisma.bucket.update({ where: { id: existing.id }, data });
    if (dto.sizeLimitBytes !== undefined) {
      const quota = await this.usage.quotaFor(storage, updated);
      await this.agent.setQuota(storage.agentUrl, updated.backendName, quota);
    }
    await this.record('bucket.updated', org, userId, storage.project, updated, ctx, {
      public: updated.public,
      changed: Object.keys(data).join(','),
    });
    return this.describeBucket(updated, storage.project.ref);
  }

  /** Marks the bucket DELETING and has the worker empty and remove it. */
  async remove(
    org: OrgContext,
    userId: string,
    projectRef: string,
    bucketRef: string,
    dto: DeleteBucketDto,
    ctx: RequestContext,
  ): Promise<void> {
    const storage = this.projects.context(await this.projects.find(org.id, projectRef));
    const bucket = await this.find(storage.project.id, bucketRef);
    if (dto.confirmName.trim().toLowerCase() !== bucket.name) {
      throw new BadRequestException('Type the bucket name to confirm');
    }
    if (!dto.force) {
      const counters = (await this.agent.usage(storage.agentUrl, [bucket.backendName]))[
        bucket.backendName
      ];
      if (counters && counters.objects > 0) {
        throw new ConflictException(
          'The bucket is not empty. Empty it first, or delete it with force.',
        );
      }
    }
    await this.prisma.bucket.update({
      where: { id: bucket.id },
      data: { status: BucketStatus.DELETING },
    });
    await this.record('bucket.deleted', org, userId, storage.project, bucket, ctx, {
      force: dto.force === true,
    });
    await this.queue.enqueueBucketDelete(bucket.id);
  }

  /** Worker side: removes the bucket and its objects from the engine, then marks it DELETED. */
  async runDelete(bucketId: string): Promise<void> {
    const bucket = await this.prisma.bucket.findUnique({
      where: { id: bucketId },
      include: { project: { include: { instance: { include: { node: true } } } } },
    });
    if (!bucket || bucket.status !== BucketStatus.DELETING) return;
    const node = bucket.project.instance?.node;
    if (node) await this.agent.deleteBucket(node.agentUrl, bucket.backendName);
    await this.prisma.bucket.update({
      where: { id: bucket.id },
      data: { status: BucketStatus.DELETED, bytesUsed: 0, objectCount: 0 },
    });
    this.usage.forget(bucket.id);
  }

  async stuckDeleting(): Promise<string[]> {
    const rows = await this.prisma.bucket.findMany({
      where: {
        status: BucketStatus.DELETING,
        updatedAt: { lt: new Date(Date.now() - 5 * 60_000) },
      },
      select: { id: true },
      take: 100,
    });
    return rows.map((row) => row.id);
  }

  /**
   * Project deletion: removes every bucket (with its objects) and key of the project from the
   * engine and confirms with the agent. Called by the deprovision job, which retries on failure.
   */
  async removeAllForProject(project: StorageProject): Promise<void> {
    const rows = await this.prisma.bucket.findMany({
      where: { projectId: project.id, status: { not: BucketStatus.DELETED } },
    });
    const keys = await this.prisma.storageKey.findMany({
      where: { projectId: project.id, revokedAt: null },
    });
    const node = project.instance?.node;
    if (!node) {
      if (rows.length > 0 || keys.length > 0) {
        throw new ConflictException('The project has no node to clean up its storage');
      }
      return;
    }
    for (const key of keys) {
      await this.agent.deleteKey(node.agentUrl, key.accessKeyId);
      await this.prisma.storageKey.update({
        where: { id: key.id },
        data: { revokedAt: new Date() },
      });
    }
    for (const bucket of rows) {
      await this.agent.deleteBucket(node.agentUrl, bucket.backendName);
      await this.prisma.bucket.update({
        where: { id: bucket.id },
        data: { status: BucketStatus.DELETED, bytesUsed: 0, objectCount: 0 },
      });
      this.usage.forget(bucket.id);
    }
    if (rows.length > 0) {
      this.logger.log(`Removed ${rows.length} bucket(s) of deleted project ${project.id}`);
    }
  }

  private validateLimits(
    storage: ProjectStorageContext,
    sizeLimit: number | null,
    maxFile: number | null,
  ): void {
    const plan = {
      ...STORAGE_LIMITS[storage.project.tier],
      totalBytes: projectQuota(storage.project.tier, storage.project.extraQuotaGb).fileLimitBytes,
    };
    if (sizeLimit !== null && sizeLimit > plan.totalBytes) {
      throw new BadRequestException(
        `The size limit cannot exceed the plan total of ${plan.totalBytes} bytes`,
      );
    }
    if (maxFile !== null && maxFile > STORAGE.maxObjectBytes) {
      throw new BadRequestException('The maximum file size is too large');
    }
    if (maxFile !== null && sizeLimit !== null && maxFile > sizeLimit) {
      throw new BadRequestException('The maximum file size cannot be larger than the bucket limit');
    }
  }

  private record(
    action: AuditAction,
    org: OrgContext,
    userId: string,
    project: { id: string; ref: string },
    bucket: Bucket,
    ctx: RequestContext,
    extra: Record<string, string | number | boolean | null> = {},
  ) {
    return this.audit.record({
      action,
      actorUserId: userId,
      organizationId: org.id,
      targetType: 'bucket',
      targetId: bucket.id,
      metadata: { projectId: project.id, bucket: bucket.name, ...extra },
      ctx,
    });
  }
}
