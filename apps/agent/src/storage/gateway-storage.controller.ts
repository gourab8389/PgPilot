import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Put,
  Query,
  Req,
  Res,
  BadRequestException,
  NotFoundException,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { z } from 'zod';
import { validStoragePath, STORAGE } from '@pg-pilot/types';
import { decodeAgentStream } from '@pg-pilot/types/agent-signing';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { AGENT_ENV, type AgentEnv } from '../config/env';
import { bucketNameSchema, uploadIdSchema } from './schemas';
import { STORAGE_DRIVER, type StorageDriver } from './storage-driver';

const key = z.string().refine((value) => validStoragePath(value), 'Invalid object path');
const owner = z.string().min(1).max(256).nullable().optional();
const part = z
  .object({
    partNumber: z.number().int().min(1).max(STORAGE.maxParts),
    etag: z.string().min(1).max(200),
  })
  .strict();
const controlSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('head'), key }).strict(),
  z.object({ op: z.literal('delete'), key }).strict(),
  z.object({ op: z.literal('copy'), from: key, to: key, owner }).strict(),
  z.object({ op: z.literal('empty'), key, owner, contentType: z.string().max(200) }).strict(),
  z
    .object({
      op: z.literal('list'),
      prefix: z
        .string()
        .refine((v) => validStoragePath(v, true))
        .default(''),
      cursor: z.string().max(2048).nullable().default(null),
      limit: z.number().int().min(1).max(1000),
      owner,
      search: z.string().max(200).optional(),
    })
    .strict(),
  z.object({ op: z.literal('start'), key, contentType: z.string().max(200), owner }).strict(),
  z
    .object({
      op: z.literal('complete'),
      key,
      uploadId: uploadIdSchema,
      parts: z.array(part).min(1).max(STORAGE.maxParts),
    })
    .strict(),
  z.object({ op: z.literal('abort'), key, uploadId: uploadIdSchema }).strict(),
]);
const metaSchema = z
  .object({
    key,
    uploadId: uploadIdSchema,
    partNumber: z.number().int().min(1).max(STORAGE.maxParts),
    size: z.number().int().min(1).max(STORAGE.maxObjectBytes),
    abortOnError: z.boolean().default(false),
  })
  .strict();
const bucketPipe = new ZodValidationPipe(bucketNameSchema);

/** Internal only: normal HMAC auth plus independently authenticated streaming frames. */
@Controller('v1/storage/gateway/:bucket')
export class GatewayStorageController {
  constructor(
    @Inject(STORAGE_DRIVER) private readonly driver: StorageDriver,
    @Inject(AGENT_ENV) private readonly env: AgentEnv,
  ) {}

  @Post('control')
  @HttpCode(200)
  async control(
    @Param('bucket', bucketPipe) bucket: string,
    @Body(new ZodValidationPipe(controlSchema)) input: z.infer<typeof controlSchema>,
  ) {
    switch (input.op) {
      case 'head':
        return { object: await this.driver.head(bucket, input.key) };
      case 'delete':
        await this.driver.deleteObject(bucket, input.key);
        return { deleted: true };
      case 'copy':
        await this.driver.copyObject(bucket, input.from, input.to, input.owner);
        return { copied: true };
      case 'empty':
        await this.driver.putEmptyObject(bucket, input.key, input.owner, input.contentType);
        return { uploaded: true };
      case 'start':
        return this.driver.createMultipart(bucket, input.key, input.contentType, input.owner);
      case 'abort':
        await this.driver.abortMultipart(bucket, input.key, input.uploadId);
        return { aborted: true };
      case 'complete': {
        if (new Set(input.parts.map((p) => p.partNumber)).size !== input.parts.length)
          throw new BadRequestException('Duplicate parts');
        await this.driver.completeMultipart(bucket, input.key, input.uploadId, input.parts);
        return { completed: true };
      }
      case 'list': {
        const listing = await this.driver.list(bucket, { ...input, recursive: true });
        const objects = [];
        for (const object of listing.objects) {
          if (input.search && !object.key.includes(input.search)) continue;
          const metadata = await this.driver.head(bucket, object.key);
          if (input.owner !== undefined && metadata?.owner !== input.owner) continue;
          objects.push({
            ...object,
            owner: metadata?.owner ?? null,
            contentType: metadata?.contentType ?? null,
          });
        }
        return { objects, prefixes: [], nextCursor: listing.nextCursor };
      }
    }
  }

  @Put('part')
  async upload(
    @Param('bucket', bucketPipe) bucket: string,
    @Query('meta') meta: string,
    @Req() req: Request,
  ) {
    let input: z.infer<typeof metaSchema>;
    try {
      input = metaSchema.parse(JSON.parse(Buffer.from(meta, 'base64url').toString()));
    } catch {
      throw new BadRequestException('Invalid stream metadata');
    }
    const signature = String(req.headers['x-spx-signature']);
    const body = Readable.from(
      decodeAgentStream(req, this.env.AGENT_SHARED_SECRET, signature, input.size),
    );
    // The S3 client may detach listeners before the async source reports a socket abort.
    body.on('error', () => undefined);
    req.setTimeout(300000, () => req.destroy());
    try {
      return await this.driver.uploadPart(
        bucket,
        input.key,
        input.uploadId,
        input.partNumber,
        body,
        input.size,
      );
    } catch {
      body.destroy();
      if (input.abortOnError)
        await this.driver.abortMultipart(bucket, input.key, input.uploadId).catch(() => undefined);
      throw new BadRequestException('Upload was interrupted or invalid');
    }
  }

  @Get('download')
  async download(
    @Param('bucket', bucketPipe) bucket: string,
    @Query('key') path: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    if (!validStoragePath(path)) throw new BadRequestException('Invalid object path');
    const range = req.headers.range;
    if (range && !/^bytes=\d*-\d*$/.test(range)) throw new BadRequestException('Invalid Range');
    const object = await this.driver.getObject(bucket, path, range);
    if (!object) throw new NotFoundException('Object not found');
    res.status(object.contentRange ? 206 : 200);
    res.setHeader('content-type', object.contentType ?? 'application/octet-stream');
    res.setHeader('accept-ranges', 'bytes');
    if (object.contentRange) res.setHeader('content-range', object.contentRange);
    if (object.size !== null) res.setHeader('content-length', object.size);
    if (object.etag) res.setHeader('etag', object.etag);
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('content-security-policy', "default-src 'none'; sandbox");
    res.on('close', () => object.body.destroy());
    await pipeline(object.body, res).catch(() => undefined);
  }
}
