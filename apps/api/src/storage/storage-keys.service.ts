import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { STORAGE } from '@pg-pilot/types';
import { AuditService, type AuditAction } from '../audit/audit.service';
import type { RequestContext } from '../auth/auth.types';
import type { Env } from '../config/env.schema';
import { BucketStatus, type StorageKey } from '../generated/prisma/client';
import type { OrgContext } from '../orgs/rbac/org-context';
import { PrismaService } from '../prisma/prisma.service';
import { SecretBox } from '../secrets/secret-box';
import { CreatedStorageKeyDto, CreateStorageKeyDto, StorageKeyDto } from './dto/storage.dto';
import { StorageAgent } from './storage-agent';
import { StorageProjects } from './storage-projects';

const toDto = (key: StorageKey): StorageKeyDto => ({
  id: key.id,
  name: key.name,
  accessKeyId: key.accessKeyId,
  scope: key.scope,
  bucketIds: key.bucketIds,
  permission: key.permission,
  lastUsedAt: key.lastUsedAt,
  revokedAt: key.revokedAt,
  createdAt: key.createdAt,
});

/**
 * S3 access keys of a project. A key only ever gets grants on this project's own buckets, so
 * it cannot reach another project's data. The secret is shown once and kept encrypted.
 */
@Injectable()
export class StorageKeysService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly agent: StorageAgent,
    private readonly projects: StorageProjects,
    private readonly secrets: SecretBox,
    private readonly audit: AuditService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  /** The endpoint clients put into their S3 configuration. */
  get endpoint(): string {
    return this.config.get('STORAGE_PUBLIC_ENDPOINT', { infer: true });
  }

  async list(orgId: string, projectRef: string): Promise<StorageKeyDto[]> {
    const project = await this.projects.find(orgId, projectRef);
    const rows = await this.prisma.storageKey.findMany({
      where: { projectId: project.id },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map(toDto);
  }

  async create(
    org: OrgContext,
    userId: string,
    projectRef: string,
    dto: CreateStorageKeyDto,
    ctx: RequestContext,
  ): Promise<CreatedStorageKeyDto> {
    const storage = this.projects.context(await this.projects.find(org.id, projectRef));
    const { project } = storage;
    const active = await this.prisma.storageKey.count({
      where: { projectId: project.id, revokedAt: null },
    });
    if (active >= STORAGE.maxKeysPerProject) {
      throw new ConflictException(
        `A project can have ${STORAGE.maxKeysPerProject} active keys. Revoke one first.`,
      );
    }

    const buckets = await this.prisma.bucket.findMany({
      where: { projectId: project.id, status: BucketStatus.ACTIVE },
    });
    let chosen = buckets;
    if (dto.scope === 'BUCKET_LIST') {
      if (!dto.bucketIds || dto.bucketIds.length === 0) {
        throw new BadRequestException('Choose at least one bucket for this key');
      }
      const wanted = new Set(dto.bucketIds.map((id) => id.toLowerCase()));
      chosen = buckets.filter((bucket) => wanted.has(bucket.id));
      if (chosen.length !== wanted.size) {
        // Also what happens for a bucket id of another project: it simply does not exist here.
        throw new BadRequestException('One of the buckets does not exist in this project');
      }
    }

    const created = await this.agent.createKey(
      storage.agentUrl,
      `${project.ref}-${dto.name}`.slice(0, 80),
      chosen.map((bucket) => ({ bucket: bucket.backendName, permission: dto.permission })),
    );
    let row: StorageKey;
    try {
      const sealed = this.secrets.seal(created.secretAccessKey, project.id);
      row = await this.prisma.storageKey.create({
        data: {
          projectId: project.id,
          name: dto.name,
          accessKeyId: created.accessKeyId,
          secretCiphertext: sealed.ciphertext,
          secretKeyId: sealed.keyId,
          scope: dto.scope,
          bucketIds: dto.scope === 'BUCKET_LIST' ? chosen.map((bucket) => bucket.id) : [],
          permission: dto.permission,
          createdById: userId,
        },
      });
    } catch (error) {
      await this.agent.deleteKey(storage.agentUrl, created.accessKeyId).catch(() => undefined);
      throw error;
    }

    await this.record('storage.key_created', org, userId, project.id, row, ctx);
    return {
      ...toDto(row),
      secretAccessKey: created.secretAccessKey,
      endpoint: this.endpoint,
      region: 'garage',
    };
  }

  async revoke(
    org: OrgContext,
    userId: string,
    projectRef: string,
    keyId: string,
    ctx: RequestContext,
  ): Promise<void> {
    const project = await this.projects.find(org.id, projectRef);
    const key = await this.prisma.storageKey.findFirst({
      where: { id: keyId, projectId: project.id },
    });
    if (!key) throw new NotFoundException('Key not found');
    if (key.revokedAt) return;
    const storage = this.projects.context(project);
    await this.agent.deleteKey(storage.agentUrl, key.accessKeyId);
    const revoked = await this.prisma.storageKey.update({
      where: { id: key.id },
      data: { revokedAt: new Date() },
    });
    await this.record('storage.key_revoked', org, userId, project.id, revoked, ctx);
  }

  private record(
    action: AuditAction,
    org: OrgContext,
    userId: string,
    projectId: string,
    key: StorageKey,
    ctx: RequestContext,
  ) {
    return this.audit.record({
      action,
      actorUserId: userId,
      organizationId: org.id,
      targetType: 'storage_key',
      targetId: key.id,
      // The access key id is not a secret; the secret never reaches the audit log.
      metadata: {
        projectId,
        name: key.name,
        accessKeyId: key.accessKeyId,
        scope: key.scope,
        permission: key.permission,
      },
      ctx,
    });
  }
}
