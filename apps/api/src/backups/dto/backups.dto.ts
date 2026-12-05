import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  Min,
} from 'class-validator';
import {
  BACKUP_FORMATS,
  BACKUP_LIMITS,
  BACKUP_SCHEDULE_PRESETS,
  BACKUP_TYPES,
  EXPORT_KINDS,
  JOB_STATUSES,
  PROJECT_ENVIRONMENTS,
  PROJECT_TIERS,
  type BackupFormat,
  type BackupSchedulePreset,
  type BackupTrigger,
  type BackupType,
  type ExportKind,
  type JobStatus,
  type ProjectEnvironment,
  type ProjectTier,
} from '@pg-pilot/types';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

/** Never carries storage keys, checksums or any encryption detail. */
export class BackupDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: BACKUP_TYPES }) type!: BackupType;
  @ApiProperty({ enum: ['MANUAL', 'SCHEDULED', 'PRE_RESTORE', 'PRE_DELETE'] })
  trigger!: BackupTrigger;
  @ApiProperty({ enum: BACKUP_FORMATS }) format!: BackupFormat;
  @ApiProperty({ enum: JOB_STATUSES }) status!: JobStatus;
  @ApiProperty({ nullable: true }) progress!: string | null;
  @ApiProperty({ nullable: true }) sizeBytes!: number | null;
  @ApiProperty() postgresVersion!: string;
  @ApiProperty({ nullable: true }) errorMessage!: string | null;
  @ApiProperty({ nullable: true }) createdByName!: string | null;
  @ApiProperty() createdAt!: Date;
  @ApiProperty({ nullable: true }) startedAt!: Date | null;
  @ApiProperty({ nullable: true }) finishedAt!: Date | null;
  @ApiProperty({ nullable: true }) expiresAt!: Date | null;
}

export class CreateBackupDto {
  @ApiProperty({ enum: BACKUP_TYPES })
  @IsIn(BACKUP_TYPES)
  type!: BackupType;

  @ApiProperty({ enum: BACKUP_FORMATS })
  @IsIn(BACKUP_FORMATS)
  format!: BackupFormat;
}

export class DownloadLinkDto {
  @ApiProperty({ description: 'A path on the API, valid for 5 minutes; no cookies needed' })
  url!: string;
  @ApiProperty() expiresAt!: Date;
}

export class RestoreBackupDto {
  @ApiProperty({ maxLength: 64 })
  @Transform(trim)
  @IsString()
  @Length(1, 64)
  newProjectName!: string;

  @ApiPropertyOptional({ enum: PROJECT_TIERS, description: 'Defaults to the source project tier' })
  @IsOptional()
  @IsIn(PROJECT_TIERS)
  tier?: ProjectTier;

  @ApiPropertyOptional({ enum: PROJECT_ENVIRONMENTS })
  @IsOptional()
  @IsIn(PROJECT_ENVIRONMENTS)
  environment?: ProjectEnvironment;
}

export class RestoreJobDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: JOB_STATUSES }) status!: JobStatus;
  @ApiProperty({ nullable: true }) progress!: string | null;
  @ApiProperty({ nullable: true }) errorMessage!: string | null;
  @ApiProperty({ description: 'The new project', nullable: true }) targetProjectSlug!:
    string | null;
  @ApiProperty({ nullable: true }) targetProjectName!: string | null;
  @ApiProperty() createdAt!: Date;
  @ApiProperty({ nullable: true }) finishedAt!: Date | null;
}

export class CreateExportDto {
  @ApiProperty({ enum: EXPORT_KINDS })
  @IsIn(EXPORT_KINDS)
  kind!: ExportKind;

  @ApiPropertyOptional({
    description: 'schema.table names; empty or missing exports every table',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @IsString({ each: true })
  @Length(3, 200, { each: true })
  tables?: string[];
}

export class ExportDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: EXPORT_KINDS }) kind!: ExportKind;
  @ApiProperty({ type: [String] }) tables!: string[];
  @ApiProperty({ enum: JOB_STATUSES }) status!: JobStatus;
  @ApiProperty({ nullable: true }) progress!: string | null;
  @ApiProperty({ nullable: true }) sizeBytes!: number | null;
  @ApiProperty({ nullable: true }) errorMessage!: string | null;
  @ApiProperty() expiresAt!: Date;
  @ApiProperty() createdAt!: Date;
  @ApiProperty({ nullable: true }) finishedAt!: Date | null;
}

export class BackupScheduleDto {
  @ApiProperty() enabled!: boolean;
  @ApiProperty({ enum: BACKUP_SCHEDULE_PRESETS }) preset!: BackupSchedulePreset;
  @ApiProperty({ minimum: 0, maximum: 23 }) hourUtc!: number;
  @ApiProperty({ minimum: 1, maximum: BACKUP_LIMITS.retentionDays.max }) retentionDays!: number;
  @ApiProperty({ nullable: true }) lastRunAt!: Date | null;
  @ApiProperty({ nullable: true }) nextRunAt!: Date | null;
}

export class UpdateBackupScheduleDto {
  @ApiProperty()
  @IsBoolean()
  enabled!: boolean;

  @ApiProperty({ enum: BACKUP_SCHEDULE_PRESETS })
  @IsIn(BACKUP_SCHEDULE_PRESETS)
  preset!: BackupSchedulePreset;

  @ApiProperty({ minimum: 0, maximum: 23 })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(23)
  hourUtc!: number;

  @ApiProperty({ minimum: 1, maximum: BACKUP_LIMITS.retentionDays.max })
  @Type(() => Number)
  @IsInt()
  @Min(BACKUP_LIMITS.retentionDays.min)
  @Max(BACKUP_LIMITS.retentionDays.max)
  retentionDays!: number;
}

export class TokenParamDto {
  @Matches(/^[A-Za-z0-9_.-]{20,2000}$/) token!: string;
}

export class DeletedProjectDto {
  @ApiProperty({ format: 'uuid', description: 'Id of the deleted project' }) projectId!: string;
  @ApiProperty() name!: string;
  @ApiProperty() ref!: string;
  @ApiProperty({ enum: PROJECT_TIERS }) tier!: ProjectTier;
  @ApiProperty({ enum: PROJECT_ENVIRONMENTS }) environment!: ProjectEnvironment;
  @ApiProperty() postgresVersion!: string;
  @ApiProperty() deletedAt!: Date;
  @ApiProperty({ format: 'uuid' }) backupId!: string;
  @ApiProperty({ nullable: true }) sizeBytes!: number | null;
  @ApiProperty() expiresAt!: Date;
  @ApiProperty() daysRemaining!: number;
}
