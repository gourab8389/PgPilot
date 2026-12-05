import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  Min,
} from 'class-validator';
import {
  BUCKET_NAME_PATTERN,
  BUCKET_STATUSES,
  MIME_PATTERN,
  STORAGE,
  STORAGE_KEY_PERMISSIONS,
  STORAGE_KEY_SCOPES,
  type BucketStatus,
  type StorageKeyPermission,
  type StorageKeyScope,
} from '@pg-pilot/types';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const lower = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toLowerCase() : value;

const MAX_BYTES = Number.MAX_SAFE_INTEGER;

// --- buckets ----------------------------------------------------------------------------------

export class CreateBucketDto {
  @ApiProperty({ minLength: 3, maxLength: 40, example: 'avatars' })
  @Transform(lower)
  @IsString()
  @Matches(BUCKET_NAME_PATTERN, {
    message: 'Use 3 to 40 lowercase letters, digits or hyphens, not starting or ending with a hyphen',
  })
  name!: string;

  @ApiPropertyOptional({ description: 'Anyone with the URL can read objects. Default false.' })
  @IsOptional()
  @IsBoolean()
  public?: boolean;

  @ApiPropertyOptional({ nullable: true, description: 'Total bytes the bucket may hold' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_BYTES)
  sizeLimitBytes?: number | null;

  @ApiPropertyOptional({ type: [String], description: 'type/subtype or type/*. Empty = any.' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(STORAGE.maxAllowedMimeTypes)
  @ArrayUnique()
  @Transform(({ value }) =>
    Array.isArray(value) ? value.map((v) => (typeof v === 'string' ? v.trim().toLowerCase() : v)) : value,
  )
  @Matches(MIME_PATTERN, { each: true, message: 'Use type/subtype or type/*' })
  allowedMimeTypes?: string[];

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(STORAGE.maxObjectBytes)
  maxFileSizeBytes?: number | null;
}

export class UpdateBucketDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  public?: boolean;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_BYTES)
  sizeLimitBytes?: number | null;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(STORAGE.maxAllowedMimeTypes)
  @ArrayUnique()
  @Transform(({ value }) =>
    Array.isArray(value) ? value.map((v) => (typeof v === 'string' ? v.trim().toLowerCase() : v)) : value,
  )
  @Matches(MIME_PATTERN, { each: true, message: 'Use type/subtype or type/*' })
  allowedMimeTypes?: string[];

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(STORAGE.maxObjectBytes)
  maxFileSizeBytes?: number | null;
}

export class DeleteBucketDto {
  @ApiProperty({ description: 'The bucket name, typed to confirm' })
  @Transform(trim)
  @IsString()
  @Length(1, 64)
  confirmName!: string;

  @ApiPropertyOptional({ description: 'Delete the bucket even when it still holds files' })
  @IsOptional()
  @IsBoolean()
  force?: boolean;
}

export class BucketDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ description: 'The bucket name to use with S3 clients and keys' }) s3Name!: string;
  @ApiProperty() public!: boolean;
  @ApiProperty({ nullable: true }) sizeLimitBytes!: number | null;
  @ApiProperty({ type: [String] }) allowedMimeTypes!: string[];
  @ApiProperty({ nullable: true }) maxFileSizeBytes!: number | null;
  @ApiProperty({ enum: BUCKET_STATUSES }) status!: BucketStatus;
  @ApiProperty() bytesUsed!: number;
  @ApiProperty() objectCount!: number;
  @ApiProperty({
    nullable: true,
    description: 'Stable public URL prefix, set for public buckets only',
  })
  publicUrl!: string | null;
  @ApiProperty() createdAt!: Date;
  @ApiProperty() updatedAt!: Date;
}

// --- objects ----------------------------------------------------------------------------------

export class ListObjectsQueryDto {
  @ApiPropertyOptional({ description: 'Folder path ending in "/", or a name prefix to search' })
  @IsOptional()
  @IsString()
  @Length(0, STORAGE.maxKeyLength)
  prefix?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Length(1, 2048)
  cursor?: string;

  @ApiPropertyOptional({ default: STORAGE.listPageSize.default })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(STORAGE.listPageSize.max)
  limit?: number;
}

export class ObjectEntryDto {
  @ApiProperty() key!: string;
  @ApiProperty({ description: 'Last path segment' }) name!: string;
  @ApiProperty() size!: number;
  @ApiProperty() lastModified!: string;
}

export class ObjectListingDto {
  @ApiProperty({ type: [String], description: 'Folders directly under the prefix, ending in "/"' })
  folders!: string[];
  @ApiProperty({ type: [ObjectEntryDto] }) files!: ObjectEntryDto[];
  @ApiProperty({ nullable: true }) nextCursor!: string | null;
}

export class UploadUrlDto {
  @ApiProperty({ example: 'photos/2026/cat.jpg' })
  @IsString()
  @Length(1, STORAGE.maxKeyLength)
  path!: string;

  @ApiProperty({ description: 'Exact size in bytes; the URL only accepts this size' })
  @IsInt()
  @Min(0)
  @Max(STORAGE.maxObjectBytes)
  size!: number;

  @ApiProperty({ example: 'image/jpeg' })
  @Transform(lower)
  @IsString()
  @Matches(/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/, {
    message: 'Use a type/subtype content type',
  })
  contentType!: string;
}

export class SignedUploadDto {
  @ApiProperty() url!: string;
  @ApiProperty({ enum: ['PUT'] }) method!: 'PUT';
  @ApiProperty({ description: 'Headers to send unchanged' }) headers!: Record<string, string>;
  @ApiProperty() key!: string;
  @ApiProperty() expiresInSeconds!: number;
}

export class MultipartStartDto extends UploadUrlDto {}

export class MultipartStartedDto {
  @ApiProperty() uploadId!: string;
  @ApiProperty() key!: string;
  @ApiProperty() partSizeBytes!: number;
  @ApiProperty() partCount!: number;
  @ApiProperty() expiresInSeconds!: number;
}

export class MultipartPartsDto {
  @ApiProperty() @IsString() @Length(1, STORAGE.maxKeyLength) path!: string;
  @ApiProperty() @IsString() @Length(1, 512) uploadId!: string;
  @ApiProperty({ description: 'Total file size, as given when the upload started' })
  @IsInt()
  @Min(1)
  @Max(STORAGE.maxObjectBytes)
  size!: number;
  @ApiProperty({ type: [Number], description: 'Part numbers to sign (at most 50 per call)' })
  @IsArray()
  @ArrayMaxSize(50)
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(STORAGE.maxParts, { each: true })
  partNumbers!: number[];
}

export class MultipartPartUrlsDto {
  @ApiProperty({
    type: 'array',
    items: {
      type: 'object',
      properties: {
        partNumber: { type: 'number' },
        url: { type: 'string' },
        contentLength: { type: 'number' },
      },
    },
  })
  parts!: { partNumber: number; url: string; contentLength: number }[];
  @ApiProperty() expiresInSeconds!: number;
}

class PartEtagDto {
  @ApiProperty() @IsInt() @Min(1) @Max(STORAGE.maxParts) partNumber!: number;
  @ApiProperty() @IsString() @Length(1, 200) etag!: string;
}

export class MultipartCompleteDto {
  @ApiProperty() @IsString() @Length(1, STORAGE.maxKeyLength) path!: string;
  @ApiProperty() @IsString() @Length(1, 512) uploadId!: string;
  @ApiProperty({ type: [PartEtagDto] })
  @IsArray()
  @ArrayMaxSize(STORAGE.maxParts)
  @Type(() => PartEtagDto)
  parts!: PartEtagDto[];
}

export class MultipartAbortDto {
  @ApiProperty() @IsString() @Length(1, STORAGE.maxKeyLength) path!: string;
  @ApiProperty() @IsString() @Length(1, 512) uploadId!: string;
}

export class DownloadUrlDto {
  @ApiProperty() @IsString() @Length(1, STORAGE.maxKeyLength) path!: string;

  @ApiPropertyOptional({ description: 'Ask the browser to save the file instead of showing it' })
  @IsOptional()
  @IsBoolean()
  download?: boolean;
}

export class SignedDownloadDto {
  @ApiProperty() url!: string;
  @ApiProperty() expiresInSeconds!: number;
  @ApiProperty({ nullable: true, description: 'Set when the bucket is public' })
  publicUrl!: string | null;
}

export class FolderDto {
  @ApiProperty() @IsString() @Length(1, STORAGE.maxKeyLength) path!: string;
}

export class MoveObjectDto {
  @ApiProperty() @IsString() @Length(1, STORAGE.maxKeyLength) from!: string;
  @ApiProperty() @IsString() @Length(1, STORAGE.maxKeyLength) to!: string;
}

export class DeleteObjectQueryDto {
  @ApiProperty() @IsString() @Length(1, STORAGE.maxKeyLength) path!: string;
}

// --- keys -------------------------------------------------------------------------------------

export class CreateStorageKeyDto {
  @ApiProperty({ maxLength: STORAGE.maxKeyNameLength })
  @Transform(trim)
  @IsString()
  @Length(1, STORAGE.maxKeyNameLength)
  name!: string;

  @ApiProperty({ enum: STORAGE_KEY_SCOPES })
  @IsIn(STORAGE_KEY_SCOPES)
  scope!: StorageKeyScope;

  @ApiPropertyOptional({ type: [String], description: 'Required for BUCKET_LIST' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  bucketIds?: string[];

  @ApiProperty({ enum: STORAGE_KEY_PERMISSIONS })
  @IsIn(STORAGE_KEY_PERMISSIONS)
  permission!: StorageKeyPermission;
}

export class StorageKeyDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ description: 'The S3 access key id' }) accessKeyId!: string;
  @ApiProperty({ enum: STORAGE_KEY_SCOPES }) scope!: StorageKeyScope;
  @ApiProperty({ type: [String] }) bucketIds!: string[];
  @ApiProperty({ enum: STORAGE_KEY_PERMISSIONS }) permission!: StorageKeyPermission;
  @ApiProperty({ nullable: true }) lastUsedAt!: Date | null;
  @ApiProperty({ nullable: true }) revokedAt!: Date | null;
  @ApiProperty() createdAt!: Date;
}

export class CreatedStorageKeyDto extends StorageKeyDto {
  @ApiProperty({ description: 'Shown once, never again' }) secretAccessKey!: string;
  @ApiProperty() endpoint!: string;
  @ApiProperty() region!: string;
}

// --- usage ------------------------------------------------------------------------------------

export class BucketUsageDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() bytesUsed!: number;
  @ApiProperty() objectCount!: number;
  @ApiProperty({ nullable: true }) limitBytes!: number | null;
}

export class StorageUsageDto {
  @ApiProperty() bytesUsed!: number;
  @ApiProperty() objectCount!: number;
  @ApiProperty() limitBytes!: number;
  @ApiProperty() bucketCount!: number;
  @ApiProperty() maxBuckets!: number;
  @ApiProperty() refreshedAt!: Date;
  @ApiProperty({ type: [BucketUsageDto] }) buckets!: BucketUsageDto[];
  @ApiProperty({ description: 'S3 endpoint to use with storage keys' }) endpoint!: string;
  @ApiProperty() region!: string;
}

export class OrgStorageProjectDto {
  @ApiProperty({ format: 'uuid' }) projectId!: string;
  @ApiProperty() name!: string;
  @ApiProperty() slug!: string;
  @ApiProperty() tier!: string;
  @ApiProperty() bytesUsed!: number;
  @ApiProperty() objectCount!: number;
  @ApiProperty() limitBytes!: number;
  @ApiProperty() bucketCount!: number;
  @ApiProperty() maxBuckets!: number;
}
