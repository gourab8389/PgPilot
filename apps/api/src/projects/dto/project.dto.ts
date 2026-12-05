import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  DEFAULT_POSTGRES_VERSION,
  POSTGRES_VERSIONS,
  PROJECT_ENVIRONMENTS,
  PROJECT_REGIONS,
  PROJECT_STATUSES,
  PROJECT_TIERS,
  INSTANCE_KINDS,
  type InstanceKind,
  type PostgresVersion,
  type ProjectEnvironment,
  type ProjectRegion,
  type ProjectStatus,
  type ProjectTier,
} from '@pg-pilot/types';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  Length,
  MaxLength,
} from 'class-validator';
import { CursorPageQueryDto } from '../../orgs/dto/common.dto';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class CreateProjectDto {
  @ApiProperty({ example: 'Billing service', maxLength: 64 })
  @Transform(trim)
  @IsString()
  @Length(1, 64)
  name!: string;

  @ApiProperty({ enum: PROJECT_ENVIRONMENTS })
  @IsIn(PROJECT_ENVIRONMENTS)
  environment!: ProjectEnvironment;

  @ApiProperty({ enum: PROJECT_TIERS })
  @IsIn(PROJECT_TIERS)
  tier!: ProjectTier;

  @ApiPropertyOptional({ enum: POSTGRES_VERSIONS, default: DEFAULT_POSTGRES_VERSION })
  @IsOptional()
  @IsIn(POSTGRES_VERSIONS)
  postgresVersion: PostgresVersion = DEFAULT_POSTGRES_VERSION;
}

export class UpdateProjectDto {
  @ApiProperty({ maxLength: 64 })
  @Transform(trim)
  @IsString()
  @Length(1, 64)
  name!: string;
}

export class DeleteProjectDto {
  @ApiProperty({ description: 'Must equal the project name exactly' })
  @IsString()
  @IsNotEmpty()
  confirmName!: string;

  @ApiPropertyOptional({
    description: 'Take a last backup first and keep it for 7 days (the project must be active)',
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  keepFinalBackup?: boolean;
}

export class ProjectListQueryDto extends CursorPageQueryDto {
  @ApiPropertyOptional({ enum: PROJECT_STATUSES })
  @IsOptional()
  @IsIn(PROJECT_STATUSES)
  status?: ProjectStatus;

  @ApiPropertyOptional({ description: 'Case-insensitive search in the project name' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  search?: string;
}

class ProjectCreatorDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty()
  name!: string;
}

/** Resource limits of the project's database (from its instance, or its tier before that exists). */
export class ProjectResourcesDto {
  @ApiProperty({ enum: INSTANCE_KINDS })
  kind!: InstanceKind;

  @ApiProperty({ description: 'vCPUs; a nominal share for shared databases' })
  cpuLimit!: number;

  @ApiProperty()
  memoryLimitMb!: number;

  @ApiProperty()
  maxConnections!: number;
}

export class ProjectDto {
  @ApiProperty() extraQuotaGb!: number;
  @ApiProperty() quotaReadOnly!: boolean;
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  organizationId!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty()
  slug!: string;

  @ApiProperty({ description: 'Public identifier used in endpoints and API URLs' })
  ref!: string;

  @ApiProperty({ enum: PROJECT_REGIONS })
  region!: ProjectRegion;

  @ApiProperty({ enum: PROJECT_ENVIRONMENTS })
  environment!: ProjectEnvironment;

  @ApiProperty({ enum: POSTGRES_VERSIONS })
  postgresVersion!: string;

  @ApiProperty({ enum: PROJECT_TIERS })
  tier!: ProjectTier;

  @ApiProperty({ enum: PROJECT_STATUSES })
  status!: ProjectStatus;

  @ApiProperty({ type: String, nullable: true })
  statusMessage!: string | null;

  @ApiProperty({ type: ProjectResourcesDto })
  resources!: ProjectResourcesDto;

  @ApiProperty({ type: ProjectCreatorDto })
  createdBy!: ProjectCreatorDto;

  @ApiProperty()
  createdAt!: Date;

  @ApiProperty()
  updatedAt!: Date;
}

export class ProjectPageDto {
  @ApiProperty({ type: [ProjectDto] })
  items!: ProjectDto[];

  @ApiProperty({ type: String, nullable: true, format: 'uuid' })
  nextCursor!: string | null;

  @ApiProperty({ description: 'Projects matching the filters (all pages)' })
  total!: number;
}
