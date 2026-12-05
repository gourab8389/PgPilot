import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Post,
  Put,
  Query,
  Res,
} from '@nestjs/common';
import type {
  AgentBucketUsage,
  AgentPresigned,
  AgentStorageHealth,
  AgentStorageKey,
  AgentStorageListing,
  StorageKeyPermission,
} from '@pg-pilot/types';
import type { Response } from 'express';
import { pipeline } from 'node:stream';
import type { ZodType } from 'zod';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { GarageEngine } from './garage-engine.service';
import {
  accessKeyIdSchema,
  bucketNameSchema,
  copySchema,
  corsSchema,
  createBucketSchema,
  createKeySchema,
  folderSchema,
  grantSchema,
  keyQuerySchema,
  listQuerySchema,
  multipartAbortSchema,
  multipartCompleteSchema,
  multipartPartsSchema,
  multipartStartSchema,
  policySchema,
  presignSchema,
  quotaSchema,
  revokeGrantSchema,
  usageBatchSchema,
} from './schemas';
import { STORAGE_DRIVER, type StorageDriver } from './storage-driver';

const bucketPipe = new ZodValidationPipe(bucketNameSchema);
const keyIdPipe = new ZodValidationPipe(accessKeyIdSchema);
const pipe = <T>(schema: ZodType<T>) => new ZodValidationPipe(schema);

type Grant = { bucket: string; permission: StorageKeyPermission };

/** Object storage. Every route is HMAC signed like the rest of the agent API. */
@Controller('v1/storage')
export class StorageController {
  constructor(
    @Inject(STORAGE_DRIVER) private readonly driver: StorageDriver,
    private readonly engine: GarageEngine,
  ) {}

  @Get('health')
  async health(): Promise<AgentStorageHealth> {
    try {
      await this.engine.ensureRunning();
    } catch {
      return { ok: false, engine: 'garage', version: null };
    }
    return this.driver.health();
  }

  // --- buckets ----------------------------------------------------------------------------------

  @Put('buckets/:bucket')
  @HttpCode(200)
  async createBucket(
    @Param('bucket', bucketPipe) bucket: string,
    @Body(pipe(createBucketSchema)) input: { quotaBytes: number | null; corsOrigins: string[] },
  ): Promise<{ created: true }> {
    await this.driver.createBucket(bucket, input);
    return { created: true };
  }

  /** Removes the bucket with everything in it. */
  @Delete('buckets/:bucket')
  deleteBucket(@Param('bucket', bucketPipe) bucket: string): Promise<{ deletedObjects: number }> {
    return this.driver.deleteBucket(bucket);
  }

  @Post('buckets/:bucket/quota')
  @HttpCode(200)
  async setQuota(
    @Param('bucket', bucketPipe) bucket: string,
    @Body(pipe(quotaSchema)) input: { quotaBytes: number | null },
  ): Promise<{ ok: true }> {
    await this.driver.setQuota(bucket, input.quotaBytes);
    return { ok: true };
  }

  /** "Bucket policy": the only policy this platform has is public or private. */
  @Post('buckets/:bucket/policy')
  @HttpCode(200)
  async setPolicy(
    @Param('bucket', bucketPipe) bucket: string,
    @Body(pipe(policySchema)) input: { public: boolean },
  ): Promise<{ public: boolean }> {
    await this.driver.setPublic(bucket, input.public);
    return { public: input.public };
  }

  @Post('buckets/:bucket/cors')
  @HttpCode(200)
  async setCors(
    @Param('bucket', bucketPipe) bucket: string,
    @Body(pipe(corsSchema)) input: { corsOrigins: string[] },
  ): Promise<{ ok: true }> {
    await this.driver.setCors(bucket, input.corsOrigins);
    return { ok: true };
  }

  @Get('buckets/:bucket/usage')
  usage(@Param('bucket', bucketPipe) bucket: string): Promise<AgentBucketUsage> {
    return this.driver.usage(bucket);
  }

  @Post('usage')
  @HttpCode(200)
  async usageBatch(
    @Body(pipe(usageBatchSchema)) input: { buckets: string[] },
  ): Promise<Record<string, AgentBucketUsage | null>> {
    const out: Record<string, AgentBucketUsage | null> = {};
    for (const bucket of input.buckets) {
      out[bucket] = await this.driver.usage(bucket).catch(() => null);
    }
    return out;
  }

  // --- keys -------------------------------------------------------------------------------------

  @Post('keys')
  @HttpCode(201)
  createKey(
    @Body(pipe(createKeySchema)) input: { name: string; grants: Grant[] },
  ): Promise<AgentStorageKey> {
    return this.driver.createKey(input.name, input.grants);
  }

  @Post('keys/:accessKeyId/grants')
  @HttpCode(200)
  async grant(
    @Param('accessKeyId', keyIdPipe) accessKeyId: string,
    @Body(pipe(grantSchema)) input: Grant,
  ): Promise<{ ok: true }> {
    await this.driver.grantKey(accessKeyId, input);
    return { ok: true };
  }

  @Post('keys/:accessKeyId/revoke-grant')
  @HttpCode(200)
  async revokeGrant(
    @Param('accessKeyId', keyIdPipe) accessKeyId: string,
    @Body(pipe(revokeGrantSchema)) input: { bucket: string },
  ): Promise<{ ok: true }> {
    await this.driver.revokeGrant(accessKeyId, input.bucket);
    return { ok: true };
  }

  @Delete('keys/:accessKeyId')
  async deleteKey(
    @Param('accessKeyId', keyIdPipe) accessKeyId: string,
  ): Promise<{ deleted: true }> {
    await this.driver.deleteKey(accessKeyId);
    return { deleted: true };
  }

  // --- objects ----------------------------------------------------------------------------------

  @Get('buckets/:bucket/objects')
  list(
    @Param('bucket', bucketPipe) bucket: string,
    @Query(pipe(listQuerySchema)) query: { prefix: string; cursor: string | null; limit: number },
  ): Promise<AgentStorageListing> {
    return this.driver.list(bucket, query);
  }

  @Get('buckets/:bucket/object')
  async head(
    @Param('bucket', bucketPipe) bucket: string,
    @Query(pipe(keyQuerySchema)) query: { key: string },
  ): Promise<{ size: number; contentType: string | null }> {
    const found = await this.driver.head(bucket, query.key);
    if (!found) throw new NotFoundException('Object not found');
    return found;
  }

  @Delete('buckets/:bucket/object')
  async deleteObject(
    @Param('bucket', bucketPipe) bucket: string,
    @Query(pipe(keyQuerySchema)) query: { key: string },
  ): Promise<{ deleted: true }> {
    await this.driver.deleteObject(bucket, query.key);
    return { deleted: true };
  }

  @Post('buckets/:bucket/objects/copy')
  @HttpCode(200)
  async copy(
    @Param('bucket', bucketPipe) bucket: string,
    @Body(pipe(copySchema)) input: { from: string; to: string },
  ): Promise<{ copied: true }> {
    await this.driver.copyObject(bucket, input.from, input.to);
    return { copied: true };
  }

  @Post('buckets/:bucket/objects/folder')
  @HttpCode(200)
  async folder(
    @Param('bucket', bucketPipe) bucket: string,
    @Body(pipe(folderSchema)) input: { prefix: string },
  ): Promise<{ created: true }> {
    const key = input.prefix.endsWith('/') ? input.prefix : `${input.prefix}/`;
    await this.driver.putEmptyObject(bucket, key);
    return { created: true };
  }

  @Post('buckets/:bucket/presign')
  @HttpCode(200)
  presign(
    @Param('bucket', bucketPipe) bucket: string,
    @Body(pipe(presignSchema)) input: Parameters<StorageDriver['presign']>[1],
  ): Promise<AgentPresigned> {
    return this.driver.presign(bucket, input);
  }

  // --- multipart --------------------------------------------------------------------------------

  @Post('buckets/:bucket/multipart')
  @HttpCode(200)
  startMultipart(
    @Param('bucket', bucketPipe) bucket: string,
    @Body(pipe(multipartStartSchema)) input: { key: string; contentType: string | null },
  ): Promise<{ uploadId: string }> {
    return this.driver.createMultipart(bucket, input.key, input.contentType);
  }

  @Post('buckets/:bucket/multipart/parts')
  @HttpCode(200)
  async partUrls(
    @Param('bucket', bucketPipe) bucket: string,
    @Body(pipe(multipartPartsSchema))
    input: {
      key: string;
      uploadId: string;
      expiresInSeconds: number;
      parts: { partNumber: number; contentLength: number }[];
    },
  ): Promise<{ parts: { partNumber: number; url: string }[] }> {
    return {
      parts: await this.driver.presignParts(
        bucket,
        input.key,
        input.uploadId,
        input.parts,
        input.expiresInSeconds,
      ),
    };
  }

  @Post('buckets/:bucket/multipart/complete')
  @HttpCode(200)
  async completeMultipart(
    @Param('bucket', bucketPipe) bucket: string,
    @Body(pipe(multipartCompleteSchema))
    input: { key: string; uploadId: string; parts: { partNumber: number; etag: string }[] },
  ): Promise<{ completed: true }> {
    await this.driver.completeMultipart(bucket, input.key, input.uploadId, input.parts);
    return { completed: true };
  }

  @Post('buckets/:bucket/multipart/abort')
  @HttpCode(200)
  async abortMultipart(
    @Param('bucket', bucketPipe) bucket: string,
    @Body(pipe(multipartAbortSchema)) input: { key: string; uploadId: string },
  ): Promise<{ aborted: true }> {
    await this.driver.abortMultipart(bucket, input.key, input.uploadId);
    return { aborted: true };
  }

  // --- public reads -----------------------------------------------------------------------------

  /**
   * Anonymous reads for the proxy: serves an object only when the bucket carries the engine's
   * public flag. Private buckets answer 404, as if the object did not exist.
   */
  @Get('buckets/:bucket/public-object')
  async publicObject(
    @Param('bucket', bucketPipe) bucket: string,
    @Query(pipe(keyQuerySchema)) query: { key: string },
    @Res() res: Response,
    @Headers('range') range?: string,
  ): Promise<void> {
    if (!(await this.driver.isPublic(bucket))) throw new NotFoundException('Object not found');
    const object = await this.driver.getObject(bucket, query.key, /^bytes=\d*-\d*$/.test(range ?? '') ? range : undefined);
    if (!object) throw new NotFoundException('Object not found');
    res.setHeader('accept-ranges', 'bytes');
    if (object.contentRange) {
      res.status(206);
      res.setHeader('content-range', object.contentRange);
    }
    res.setHeader('content-type', object.contentType ?? 'application/octet-stream');
    if (object.size !== null) res.setHeader('content-length', String(object.size));
    if (object.etag) res.setHeader('etag', object.etag);
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('content-security-policy', "default-src 'none'; sandbox");
    pipeline(object.body, res, () => undefined);
  }
}
