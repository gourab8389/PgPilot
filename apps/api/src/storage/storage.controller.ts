import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseInterceptors,
} from '@nestjs/common';
import { ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { AuthenticatedUser, RequestContext } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { ReqContext } from '../auth/decorators/request-context.decorator';
import { NoStoreInterceptor } from '../credentials/no-store.interceptor';
import { CurrentOrg } from '../orgs/rbac/org-context';
import type { OrgContext } from '../orgs/rbac/org-context';
import { OrgScoped, RequirePermission } from '../orgs/rbac/permissions.guard';
import { RATE_LIMITS } from '../throttling/throttling.module';
import { AgentErrorsInterceptor } from './agent-errors.interceptor';
import { BucketsService } from './buckets.service';
import {
  BucketDto,
  CreateBucketDto,
  CreatedStorageKeyDto,
  CreateStorageKeyDto,
  DeleteBucketDto,
  DeleteObjectQueryDto,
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
  OrgStorageProjectDto,
  SignedDownloadDto,
  SignedUploadDto,
  StorageKeyDto,
  StorageUsageDto,
  UpdateBucketDto,
  UploadUrlDto,
} from './dto/storage.dto';
import { ObjectsService } from './objects.service';
import { StorageKeysService } from './storage-keys.service';
import { StorageProjects } from './storage-projects';
import { StorageUsageService } from './storage-usage.service';

const PROJECT_PARAM = ApiParam({
  name: 'projectId',
  description: 'Project ref (20 characters), id (UUID) or slug',
});
const BUCKET_PARAM = ApiParam({ name: 'bucketId', description: 'Bucket id (UUID) or name' });

/** Buckets, objects and storage keys of a project. Responses are uncacheable. */
@ApiTags('storage')
@OrgScoped()
@Controller('orgs/:orgId/projects/:projectId/storage')
@UseInterceptors(NoStoreInterceptor, AgentErrorsInterceptor)
export class StorageController {
  constructor(
    private readonly buckets: BucketsService,
    private readonly objects: ObjectsService,
    private readonly keys: StorageKeysService,
    private readonly usage: StorageUsageService,
    private readonly projects: StorageProjects,
  ) {}

  // --- usage ------------------------------------------------------------------------------------

  @Get('usage')
  @RequirePermission('storage.read')
  @PROJECT_PARAM
  @ApiOperation({ summary: 'Bytes and objects used against the plan limits' })
  async getUsage(
    @CurrentOrg() org: OrgContext,
    @Param('projectId') projectId: string,
  ): Promise<StorageUsageDto> {
    const usage = await this.usage.usage(await this.projects.active(org.id, projectId));
    return { ...usage, endpoint: this.keys.endpoint, region: 'garage' };
  }

  // --- buckets ----------------------------------------------------------------------------------

  @Post('buckets')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('storage.write')
  @PROJECT_PARAM
  @ApiOperation({ summary: 'Create a bucket (plan limit on the number of buckets)' })
  createBucket(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
    @Body() dto: CreateBucketDto,
    @ReqContext() ctx: RequestContext,
  ): Promise<BucketDto> {
    return this.buckets.create(org, user.id, projectId, dto, ctx);
  }

  @Get('buckets')
  @RequirePermission('storage.read')
  @PROJECT_PARAM
  @ApiOperation({ summary: 'List buckets' })
  listBuckets(
    @CurrentOrg() org: OrgContext,
    @Param('projectId') projectId: string,
  ): Promise<BucketDto[]> {
    return this.buckets.list(org.id, projectId);
  }

  @Get('buckets/:bucketId')
  @RequirePermission('storage.read')
  @PROJECT_PARAM
  @BUCKET_PARAM
  @ApiOperation({ summary: 'Get one bucket' })
  getBucket(
    @CurrentOrg() org: OrgContext,
    @Param('projectId') projectId: string,
    @Param('bucketId') bucketId: string,
  ): Promise<BucketDto> {
    return this.buckets.get(org.id, projectId, bucketId);
  }

  @Patch('buckets/:bucketId')
  @RequirePermission('storage.write')
  @PROJECT_PARAM
  @BUCKET_PARAM
  @ApiOperation({ summary: 'Change the public flag, size limit, file types or file size limit' })
  updateBucket(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
    @Param('bucketId') bucketId: string,
    @Body() dto: UpdateBucketDto,
    @ReqContext() ctx: RequestContext,
  ): Promise<BucketDto> {
    return this.buckets.update(org, user.id, projectId, bucketId, dto, ctx);
  }

  @Delete('buckets/:bucketId')
  @HttpCode(HttpStatus.ACCEPTED)
  @RequirePermission('storage.delete')
  @PROJECT_PARAM
  @BUCKET_PARAM
  @ApiOperation({
    summary: 'Delete a bucket',
    description:
      'Type the bucket name to confirm. The bucket must be empty unless `force` is true. Runs in the background.',
  })
  async deleteBucket(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
    @Param('bucketId') bucketId: string,
    @Body() dto: DeleteBucketDto,
    @ReqContext() ctx: RequestContext,
  ): Promise<{ status: 'DELETING' }> {
    await this.buckets.remove(org, user.id, projectId, bucketId, dto, ctx);
    return { status: 'DELETING' };
  }

  // --- objects ----------------------------------------------------------------------------------

  @Get('buckets/:bucketId/objects')
  @RequirePermission('storage.read')
  @PROJECT_PARAM
  @BUCKET_PARAM
  @ApiOperation({ summary: 'List folders and files under a prefix (cursor pagination)' })
  listObjects(
    @CurrentOrg() org: OrgContext,
    @Param('projectId') projectId: string,
    @Param('bucketId') bucketId: string,
    @Query() query: ListObjectsQueryDto,
  ): Promise<ObjectListingDto> {
    return this.objects.list(org.id, projectId, bucketId, query);
  }

  @Post('buckets/:bucketId/objects/upload-url')
  @HttpCode(HttpStatus.OK)
  @Throttle(RATE_LIMITS.storageSign)
  @RequirePermission('storage.write')
  @PROJECT_PARAM
  @BUCKET_PARAM
  @ApiOperation({
    summary: 'Presigned upload URL (5 minutes)',
    description:
      'Size, file type and quota are checked before signing. The URL accepts exactly this size and content type.',
  })
  uploadUrl(
    @CurrentOrg() org: OrgContext,
    @Param('projectId') projectId: string,
    @Param('bucketId') bucketId: string,
    @Body() dto: UploadUrlDto,
  ): Promise<SignedUploadDto> {
    return this.objects.uploadUrl(org.id, projectId, bucketId, dto);
  }

  @Post('buckets/:bucketId/objects/multipart')
  @HttpCode(HttpStatus.OK)
  @Throttle(RATE_LIMITS.storageSign)
  @RequirePermission('storage.write')
  @PROJECT_PARAM
  @BUCKET_PARAM
  @ApiOperation({ summary: 'Start a multipart upload for a large file' })
  multipartStart(
    @CurrentOrg() org: OrgContext,
    @Param('projectId') projectId: string,
    @Param('bucketId') bucketId: string,
    @Body() dto: MultipartStartDto,
  ): Promise<MultipartStartedDto> {
    return this.objects.multipartStart(org.id, projectId, bucketId, dto);
  }

  @Post('buckets/:bucketId/objects/multipart/parts')
  @HttpCode(HttpStatus.OK)
  @Throttle(RATE_LIMITS.storageSign)
  @RequirePermission('storage.write')
  @PROJECT_PARAM
  @BUCKET_PARAM
  @ApiOperation({ summary: 'Presigned URLs for some parts of a multipart upload' })
  multipartParts(
    @CurrentOrg() org: OrgContext,
    @Param('projectId') projectId: string,
    @Param('bucketId') bucketId: string,
    @Body() dto: MultipartPartsDto,
  ): Promise<MultipartPartUrlsDto> {
    return this.objects.multipartParts(org.id, projectId, bucketId, dto);
  }

  @Post('buckets/:bucketId/objects/multipart/complete')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('storage.write')
  @PROJECT_PARAM
  @BUCKET_PARAM
  @ApiOperation({ summary: 'Finish a multipart upload' })
  multipartComplete(
    @CurrentOrg() org: OrgContext,
    @Param('projectId') projectId: string,
    @Param('bucketId') bucketId: string,
    @Body() dto: MultipartCompleteDto,
  ): Promise<{ key: string; size: number }> {
    return this.objects.multipartComplete(org.id, projectId, bucketId, dto);
  }

  @Post('buckets/:bucketId/objects/multipart/abort')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission('storage.write')
  @PROJECT_PARAM
  @BUCKET_PARAM
  @ApiOperation({ summary: 'Abandon a multipart upload and free its parts' })
  multipartAbort(
    @CurrentOrg() org: OrgContext,
    @Param('projectId') projectId: string,
    @Param('bucketId') bucketId: string,
    @Body() dto: MultipartAbortDto,
  ): Promise<void> {
    return this.objects.multipartAbort(org.id, projectId, bucketId, dto);
  }

  @Post('buckets/:bucketId/objects/download-url')
  @HttpCode(HttpStatus.OK)
  @Throttle(RATE_LIMITS.storageSign)
  @RequirePermission('storage.read')
  @PROJECT_PARAM
  @BUCKET_PARAM
  @ApiOperation({ summary: 'Presigned download URL (5 minutes)' })
  downloadUrl(
    @CurrentOrg() org: OrgContext,
    @Param('projectId') projectId: string,
    @Param('bucketId') bucketId: string,
    @Body() dto: DownloadUrlDto,
  ): Promise<SignedDownloadDto> {
    return this.objects.downloadUrl(org.id, projectId, bucketId, dto);
  }

  @Delete('buckets/:bucketId/objects')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission('storage.delete')
  @PROJECT_PARAM
  @BUCKET_PARAM
  @ApiOperation({ summary: 'Delete one file (or an empty folder)' })
  deleteObject(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
    @Param('bucketId') bucketId: string,
    @Query() query: DeleteObjectQueryDto,
    @ReqContext() ctx: RequestContext,
  ): Promise<void> {
    return this.objects.deleteObject(org, user.id, projectId, bucketId, query.path, ctx);
  }

  @Post('buckets/:bucketId/objects/folder')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('storage.write')
  @PROJECT_PARAM
  @BUCKET_PARAM
  @ApiOperation({ summary: 'Create a folder' })
  createFolder(
    @CurrentOrg() org: OrgContext,
    @Param('projectId') projectId: string,
    @Param('bucketId') bucketId: string,
    @Body() dto: FolderDto,
  ): Promise<{ path: string }> {
    return this.objects.createFolder(org.id, projectId, bucketId, dto);
  }

  @Post('buckets/:bucketId/objects/move')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('storage.write')
  @PROJECT_PARAM
  @BUCKET_PARAM
  @ApiOperation({ summary: 'Rename or move a file (copy, then delete the original)' })
  move(
    @CurrentOrg() org: OrgContext,
    @Param('projectId') projectId: string,
    @Param('bucketId') bucketId: string,
    @Body() dto: MoveObjectDto,
  ): Promise<{ path: string }> {
    return this.objects.move(org.id, projectId, bucketId, dto);
  }

  // --- keys -------------------------------------------------------------------------------------

  @Get('keys')
  @RequirePermission('storage.keys.manage')
  @PROJECT_PARAM
  @ApiOperation({ summary: 'List storage keys (never their secrets)' })
  listKeys(
    @CurrentOrg() org: OrgContext,
    @Param('projectId') projectId: string,
  ): Promise<StorageKeyDto[]> {
    return this.keys.list(org.id, projectId);
  }

  @Post('keys')
  @HttpCode(HttpStatus.CREATED)
  @Throttle(RATE_LIMITS.storageKey)
  @RequirePermission('storage.keys.manage')
  @PROJECT_PARAM
  @ApiOperation({
    summary: 'Create a key',
    description: 'The secret is in this response only. It cannot be shown again.',
  })
  createKey(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
    @Body() dto: CreateStorageKeyDto,
    @ReqContext() ctx: RequestContext,
  ): Promise<CreatedStorageKeyDto> {
    return this.keys.create(org, user.id, projectId, dto, ctx);
  }

  @Delete('keys/:keyId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission('storage.keys.manage')
  @PROJECT_PARAM
  @ApiOperation({ summary: 'Revoke a key; it stops working immediately' })
  revokeKey(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthenticatedUser,
    @Param('projectId') projectId: string,
    @Param('keyId', ParseUUIDPipe) keyId: string,
    @ReqContext() ctx: RequestContext,
  ): Promise<void> {
    return this.keys.revoke(org, user.id, projectId, keyId, ctx);
  }
}

/** Cross-project usage for the organization's Storage page. */
@ApiTags('storage')
@OrgScoped()
@Controller('orgs/:orgId/storage')
@UseInterceptors(NoStoreInterceptor, AgentErrorsInterceptor)
export class OrgStorageController {
  constructor(private readonly usage: StorageUsageService) {}

  @Get('overview')
  @RequirePermission('storage.read')
  @ApiOperation({ summary: 'Storage usage of every project, from the cache' })
  overview(@CurrentOrg() org: OrgContext): Promise<OrgStorageProjectDto[]> {
    return this.usage.overview(org.id);
  }
}
