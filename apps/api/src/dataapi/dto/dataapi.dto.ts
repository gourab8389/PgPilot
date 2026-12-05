import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayUnique,
  Equals,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
} from 'class-validator';
import {
  DATA_API_LIMITS,
  DATA_API_STATUSES,
  GRANT_OPERATIONS,
  GRANT_ROLES,
  REALTIME_STATUSES,
  SCHEMA_NAME_PATTERN,
  TABLE_REF_PATTERN,
  type DataApiStatus,
  type GrantOperation,
  type GrantRole,
  type RealtimeStatus,
} from '@pg-pilot/types';

/** An origin like https://app.example.com (no path), or "*". */
export const CORS_ORIGIN_PATTERN = /^(\*|https?:\/\/[A-Za-z0-9.-]+(:\d{1,5})?)$/;

export class DataApiDto {
  @ApiProperty() enabled!: boolean;
  @ApiProperty({ enum: DATA_API_STATUSES }) status!: DataApiStatus;
  @ApiProperty({ nullable: true }) statusMessage!: string | null;
  @ApiProperty({ type: [String] }) exposedSchemas!: string[];
  @ApiProperty() maxRows!: number;
  @ApiProperty({ type: [String] }) corsOrigins!: string[];
  @ApiProperty({ description: 'Stable public URL of the project (the REST API is under /rest/v1)' })
  url!: string;
  @ApiProperty({ description: 'URL of the local gateway for development' }) devUrl!: string;
  @ApiProperty({ nullable: true }) lastRequestAt!: Date | null;
  @ApiProperty({ description: 'Ready to copy, with a placeholder for the anon key' }) exampleCurl!: string;
  @ApiProperty() idleMinutes!: number;
}

export class UpdateDataApiDto {
  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(DATA_API_LIMITS.maxExposedSchemas)
  @ArrayUnique()
  @Matches(SCHEMA_NAME_PATTERN, { each: true, message: 'Invalid schema name' })
  exposedSchemas?: string[];

  @ApiPropertyOptional({ minimum: 1, maximum: DATA_API_LIMITS.maxRows.max })
  @IsOptional()
  @IsInt()
  @Min(DATA_API_LIMITS.maxRows.min)
  @Max(DATA_API_LIMITS.maxRows.max)
  maxRows?: number;

  @ApiPropertyOptional({ type: [String], description: 'Origins, or "*" for any (read-only anon use only)' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(DATA_API_LIMITS.maxCorsOrigins)
  @ArrayUnique()
  @Matches(CORS_ORIGIN_PATTERN, { each: true, message: 'Use an origin like https://app.example.com or *' })
  corsOrigins?: string[];
}

export class TableGrantsDto {
  @ApiProperty() schema!: string;
  @ApiProperty() table!: string;
  @ApiProperty() rlsEnabled!: boolean;
  @ApiProperty() rlsForced!: boolean;
  @ApiProperty() policyCount!: number;
  @ApiProperty({ enum: GRANT_OPERATIONS, isArray: true }) anon!: GrantOperation[];
  @ApiProperty({ enum: GRANT_OPERATIONS, isArray: true }) authenticated!: GrantOperation[];
  @ApiProperty() realtime!: boolean;
  @ApiProperty({
    description: 'Any grant to anon or authenticated on a table without row security',
  })
  exposedWithoutRls!: boolean;
}

export class SetGrantsDto {
  @ApiProperty({ enum: GRANT_ROLES }) @IsIn(GRANT_ROLES) role!: GrantRole;

  @ApiProperty({ enum: GRANT_OPERATIONS, isArray: true, description: 'Exactly these operations are allowed; others are removed' })
  @IsArray()
  @ArrayMaxSize(4)
  @ArrayUnique()
  @IsIn(GRANT_OPERATIONS, { each: true })
  operations!: GrantOperation[];
}

export class EnableRlsDto {
  @ApiProperty({ description: 'Must be true: the caller confirmed the change' })
  @Equals(true, { message: 'Confirm that you want to turn row level security on' })
  confirmed!: true;
}

export class RealtimeDto {
  @ApiProperty() enabled!: boolean;
  @ApiProperty({ enum: REALTIME_STATUSES }) status!: RealtimeStatus;
  @ApiProperty({ nullable: true }) statusMessage!: string | null;
  @ApiProperty({ type: [String] }) publishedTables!: string[];
  @ApiProperty() maxTables!: number;
  @ApiProperty() maxConnections!: number;
}

export class SetRealtimeTablesDto {
  @ApiProperty({ type: [String], example: ['public.notes'] })
  @IsArray()
  @ArrayMaxSize(50)
  @ArrayUnique()
  @IsString({ each: true })
  @Matches(TABLE_REF_PATTERN, { each: true, message: 'Use schema.table in lowercase' })
  tables!: string[];
}

export class RealtimeUsageDto {
  @ApiProperty() connections!: number;
  @ApiProperty() maxConnections!: number;
  @ApiProperty() tables!: number;
  @ApiProperty() maxTables!: number;
  @ApiProperty({ description: 'Always 0: realtime uses no replication slot and holds back no WAL' })
  slotLagBytes!: number;
  @ApiProperty() listening!: boolean;
}
