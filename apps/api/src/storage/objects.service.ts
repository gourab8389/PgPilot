import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  PayloadTooLargeException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { mimeAllowed, STORAGE } from '@pg-pilot/types';
import { AuditService } from '../audit/audit.service';
import type { RequestContext } from '../auth/auth.types';
import type { OrgContext } from '../orgs/rbac/org-context';
import { AgentRequestError } from '../agent/agent-client';
import { type Bucket } from '../generated/prisma/client';
import { BucketsService } from './buckets.service';
import {
  DownloadUrlDto,
  FolderDto,
  ListObjectsQueryDto,
  MoveObjectDto,
  MultipartAbortDto,
  MultipartCompleteDto,
  MultipartPartsDto,
  MultipartPartUrlsDto,
  MultipartStartDto,
  MultipartStartedDto,
  ObjectListingDto,
  SignedDownloadDto,
  SignedUploadDto,
  UploadUrlDto,
} from './dto/storage.dto';
import { StorageAgent } from './storage-agent';
import { StorageProjects, type ProjectStorageContext } from './storage-projects';
import {
  normalizeObjectKey,
  normalizePrefix,
  partCount,
  partLength,
  uploadFits,
} from './storage-rules';
import { StorageUsageService } from './storage-usage.service';

const lastSegment = (key: string) => key.split('/').filter(Boolean).pop() ?? key;

/**
 * Objects of a bucket. Everything a client may not do is refused here BEFORE a URL is signed:
 * size, content type and quota. The signed URL then binds the exact size and content type, so
 * the engine rejects an upload that differs.
 */
@Injectable()
export class ObjectsService {
  constructor(
    private readonly agent: StorageAgent,
    private readonly projects: StorageProjects,
    private readonly buckets: BucketsService,
    private readonly usage: StorageUsageService,
    private readonly audit: AuditService,
  ) {}

  private async scope(orgId: string, projectRef: string, bucketRef: string) {
    const storage = this.projects.context(await this.projects.find(orgId, projectRef));
    const bucket = await this.buckets.find(storage.project.id, bucketRef);
    return { storage, bucket };
  }

  async list(
    orgId: string,
    projectRef: string,
    bucketRef: string,
    query: ListObjectsQueryDto,
  ): Promise<ObjectListingDto> {
    const { storage, bucket } = await this.scope(orgId, projectRef, bucketRef);
    const prefix = normalizePrefix(query.prefix);
    const page = await this.agent.list(storage.agentUrl, bucket.backendName, {
      prefix,
      cursor: query.cursor ?? null,
      limit: query.limit ?? STORAGE.listPageSize.default,
    });
    return {
      folders: page.prefixes,
      files: page.objects.map((object) => ({
        key: object.key,
        name: lastSegment(object.key),
        size: object.size,
        lastModified: object.lastModified,
      })),
      nextCursor: page.nextCursor,
    };
  }

  /** Checks type, size and quota, and returns the key to use. Throws a 4xx when it will not fit. */
  private async admit(
    storage: ProjectStorageContext,
    bucket: Bucket,
    path: string,
    size: number,
    contentType: string,
  ): Promise<string> {
    const key = normalizeObjectKey(path);
    if (size > STORAGE.maxObjectBytes) throw new PayloadTooLargeException('The file is too large');
    const maxFile = bucket.maxFileSizeBytes === null ? null : Number(bucket.maxFileSizeBytes);
    if (maxFile !== null && size > maxFile) {
      throw new PayloadTooLargeException(`Files in this bucket can be at most ${maxFile} bytes`);
    }
    if (!mimeAllowed(bucket.allowedMimeTypes, contentType)) {
      throw new UnsupportedMediaTypeException(
        `This bucket only accepts: ${bucket.allowedMimeTypes.join(', ')}`,
      );
    }
    // Fresh counters: the cached ones can be a minute old.
    const totals = await this.usage.usage(storage);
    const fit = uploadFits({
      size,
      bucketBytes: totals.buckets.find((entry) => entry.id === bucket.id)?.bytesUsed ?? 0,
      bucketLimitBytes: bucket.sizeLimitBytes === null ? null : Number(bucket.sizeLimitBytes),
      projectBytes: totals.bytesUsed,
      planTotalBytes: storage.plan.totalBytes,
    });
    if (!fit.ok) {
      throw new PayloadTooLargeException(
        fit.reason === 'bucket'
          ? 'This bucket has reached its size limit'
          : 'This project has reached its storage limit',
      );
    }
    return key;
  }

  async uploadUrl(
    orgId: string,
    projectRef: string,
    bucketRef: string,
    dto: UploadUrlDto,
  ): Promise<SignedUploadDto> {
    const { storage, bucket } = await this.scope(orgId, projectRef, bucketRef);
    if (dto.size > STORAGE.multipartThresholdBytes) {
      throw new BadRequestException(
        `Files above ${STORAGE.multipartThresholdBytes} bytes must use a multipart upload`,
      );
    }
    const key = await this.admit(storage, bucket, dto.path, dto.size, dto.contentType);
    const signed = await this.agent.presign(storage.agentUrl, bucket.backendName, {
      method: 'PUT',
      key,
      expiresInSeconds: STORAGE.presignSeconds,
      contentType: dto.contentType,
      contentLength: dto.size,
    });
    return {
      url: signed.url,
      method: 'PUT',
      headers: signed.headers,
      key,
      expiresInSeconds: signed.expiresInSeconds,
    };
  }

  async multipartStart(
    orgId: string,
    projectRef: string,
    bucketRef: string,
    dto: MultipartStartDto,
  ): Promise<MultipartStartedDto> {
    const { storage, bucket } = await this.scope(orgId, projectRef, bucketRef);
    if (dto.size < 5 * 1024 * 1024) {
      throw new BadRequestException('Use a single upload for files under 5 MiB');
    }
    const key = await this.admit(storage, bucket, dto.path, dto.size, dto.contentType);
    const parts = partCount(dto.size);
    if (parts > STORAGE.maxParts) throw new PayloadTooLargeException('The file is too large');
    const { uploadId } = await this.agent.startMultipart(
      storage.agentUrl,
      bucket.backendName,
      key,
      dto.contentType,
    );
    return {
      uploadId,
      key,
      partSizeBytes: STORAGE.partSizeBytes,
      partCount: parts,
      expiresInSeconds: STORAGE.presignSeconds,
    };
  }

  async multipartParts(
    orgId: string,
    projectRef: string,
    bucketRef: string,
    dto: MultipartPartsDto,
  ): Promise<MultipartPartUrlsDto> {
    const { storage, bucket } = await this.scope(orgId, projectRef, bucketRef);
    const key = normalizeObjectKey(dto.path);
    const count = partCount(dto.size);
    const numbers = [...new Set(dto.partNumbers)].filter((n) => n >= 1 && n <= count);
    if (numbers.length === 0) throw new BadRequestException('No valid part numbers');
    const parts = numbers.map((partNumber) => ({
      partNumber,
      contentLength: partLength(dto.size, partNumber),
    }));
    const signed = await this.agent.partUrls(storage.agentUrl, bucket.backendName, {
      key,
      uploadId: dto.uploadId,
      expiresInSeconds: STORAGE.presignSeconds,
      parts,
    });
    return {
      parts: signed.parts.map((part) => ({
        ...part,
        contentLength: parts.find((p) => p.partNumber === part.partNumber)!.contentLength,
      })),
      expiresInSeconds: STORAGE.presignSeconds,
    };
  }

  async multipartComplete(
    orgId: string,
    projectRef: string,
    bucketRef: string,
    dto: MultipartCompleteDto,
  ): Promise<{ key: string; size: number }> {
    const { storage, bucket } = await this.scope(orgId, projectRef, bucketRef);
    const key = normalizeObjectKey(dto.path);
    await this.agent.completeMultipart(storage.agentUrl, bucket.backendName, {
      key,
      uploadId: dto.uploadId,
      parts: dto.parts,
    });
    const head = await this.agent.head(storage.agentUrl, bucket.backendName, key);
    const maxFile = bucket.maxFileSizeBytes === null ? null : Number(bucket.maxFileSizeBytes);
    if (maxFile !== null && head.size > maxFile) {
      // The size the client announced was a lie: the file is removed again.
      await this.agent.deleteObject(storage.agentUrl, bucket.backendName, key);
      throw new PayloadTooLargeException(`Files in this bucket can be at most ${maxFile} bytes`);
    }
    return { key, size: head.size };
  }

  async multipartAbort(
    orgId: string,
    projectRef: string,
    bucketRef: string,
    dto: MultipartAbortDto,
  ): Promise<void> {
    const { storage, bucket } = await this.scope(orgId, projectRef, bucketRef);
    await this.agent.abortMultipart(storage.agentUrl, bucket.backendName, {
      key: normalizeObjectKey(dto.path),
      uploadId: dto.uploadId,
    });
  }

  async downloadUrl(
    orgId: string,
    projectRef: string,
    bucketRef: string,
    dto: DownloadUrlDto,
  ): Promise<SignedDownloadDto> {
    const { storage, bucket } = await this.scope(orgId, projectRef, bucketRef);
    const key = normalizeObjectKey(dto.path);
    await this.agent.head(storage.agentUrl, bucket.backendName, key).catch((error) => {
      if (error instanceof AgentRequestError && error.status === 404) {
        throw new NotFoundException('File not found');
      }
      throw error;
    });
    const signed = await this.agent.presign(storage.agentUrl, bucket.backendName, {
      method: 'GET',
      key,
      expiresInSeconds: STORAGE.presignSeconds,
      downloadName: dto.download ? lastSegment(key) : undefined,
    });
    return {
      url: signed.url,
      expiresInSeconds: signed.expiresInSeconds,
      publicUrl: bucket.public
        ? `${this.buckets.publicBaseUrl(storage.project.ref, bucket.name)}/${key.split('/').map(encodeURIComponent).join('/')}`
        : null,
    };
  }

  async deleteObject(
    org: OrgContext,
    userId: string,
    projectRef: string,
    bucketRef: string,
    path: string,
    ctx: RequestContext,
  ): Promise<void> {
    const { storage, bucket } = await this.scope(org.id, projectRef, bucketRef);
    const key = normalizeObjectKey(path, { folder: path.endsWith('/') });
    if (key.endsWith('/')) {
      // Only an empty folder can be deleted; its contents are never removed implicitly.
      const inside = await this.agent.list(storage.agentUrl, bucket.backendName, {
        prefix: key,
        cursor: null,
        limit: 2,
      });
      if (inside.objects.length > 0 || inside.prefixes.length > 0) {
        throw new ConflictException('The folder is not empty. Delete its files first.');
      }
    }
    await this.agent.deleteObject(storage.agentUrl, bucket.backendName, key);
    await this.audit.record({
      action: 'storage.object_deleted',
      actorUserId: userId,
      organizationId: org.id,
      targetType: 'bucket',
      targetId: bucket.id,
      metadata: { projectId: storage.project.id, bucket: bucket.name, path: key.slice(0, 300) },
      ctx,
    });
  }

  async createFolder(
    orgId: string,
    projectRef: string,
    bucketRef: string,
    dto: FolderDto,
  ): Promise<{ path: string }> {
    const { storage, bucket } = await this.scope(orgId, projectRef, bucketRef);
    const key = normalizeObjectKey(dto.path, { folder: true });
    await this.agent.folder(storage.agentUrl, bucket.backendName, key);
    return { path: key };
  }

  /** Rename or move one file: copy, then delete the original. Never overwrites. */
  async move(
    orgId: string,
    projectRef: string,
    bucketRef: string,
    dto: MoveObjectDto,
  ): Promise<{ path: string }> {
    const { storage, bucket } = await this.scope(orgId, projectRef, bucketRef);
    const from = normalizeObjectKey(dto.from);
    const to = normalizeObjectKey(dto.to);
    if (from === to) throw new BadRequestException('The new path is the same as the old one');
    const exists = await this.agent
      .head(storage.agentUrl, bucket.backendName, to)
      .then(() => true)
      .catch(() => false);
    if (exists) throw new ConflictException('A file with this name already exists');
    await this.agent.head(storage.agentUrl, bucket.backendName, from).catch(() => {
      throw new NotFoundException('File not found');
    });
    await this.agent.copy(storage.agentUrl, bucket.backendName, from, to);
    await this.agent.deleteObject(storage.agentUrl, bucket.backendName, from);
    return { path: to };
  }
}
