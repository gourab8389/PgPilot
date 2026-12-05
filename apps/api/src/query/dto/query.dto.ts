import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  Min,
} from 'class-validator';
import { QUERY_ID_PATTERN, QUERY_LIMITS, QUERY_MODES, type QueryMode } from '@pg-pilot/types';
import { CursorPageQueryDto } from '../../orgs/dto/common.dto';

const toBoolean = ({ value }: { value: unknown }) => value === true || value === 'true';

export class RunQueryDto {
  @ApiProperty({ maxLength: QUERY_LIMITS.maxSqlBytes })
  @IsString()
  @IsNotEmpty()
  @MaxLength(QUERY_LIMITS.maxSqlBytes)
  sql!: string;

  @ApiProperty({ enum: QUERY_MODES, description: '`write` needs query.write' })
  @IsIn(QUERY_MODES)
  mode!: QueryMode;

  @ApiPropertyOptional({
    description:
      'Write mode only: set to true after the user confirmed a statement that requiresConfirmation ' +
      '(DROP, TRUNCATE, DELETE/UPDATE without WHERE). Without it such a request is not executed.',
  })
  @IsOptional()
  @IsBoolean()
  confirmed?: boolean;

  @ApiPropertyOptional({
    description: 'Client-generated id so the query can be cancelled while it runs',
  })
  @IsOptional()
  @Matches(QUERY_ID_PATTERN)
  queryId?: string;

  @ApiPropertyOptional({
    description: `Clamped to ${QUERY_LIMITS.timeoutMs.max} (default ${QUERY_LIMITS.timeoutMs.default})`,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  timeoutMs?: number;

  @ApiPropertyOptional({
    description: `Clamped to ${QUERY_LIMITS.maxRows.max} (default ${QUERY_LIMITS.maxRows.default})`,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  maxRows?: number;
}

export class SchemaQueryDto {
  @ApiPropertyOptional({ description: 'Include pg_catalog, information_schema and pg_toast' })
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  showSystem?: boolean;
}

export class TableDataQueryDto {
  @ApiPropertyOptional({ default: 100, maximum: QUERY_LIMITS.maxPreviewRows })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  limit?: number;

  @ApiPropertyOptional({ default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;

  @ApiPropertyOptional({ description: 'A column of the table; checked against the catalog' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  orderBy?: string;

  @ApiPropertyOptional({ enum: ['asc', 'desc'] })
  @IsOptional()
  @IsIn(['asc', 'desc'])
  orderDir?: 'asc' | 'desc';
}

export class QueryHistoryQueryDto extends CursorPageQueryDto {}

export class SavedQueryDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() sqlText!: string;
  @ApiProperty() shared!: boolean;
  @ApiProperty({ description: 'True when the caller created it' }) own!: boolean;
  @ApiProperty() createdByName!: string;
  @ApiProperty() createdAt!: Date;
  @ApiProperty() updatedAt!: Date;
}

export class CreateSavedQueryDto {
  @ApiProperty({ maxLength: 120 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name!: string;

  @ApiProperty({ maxLength: QUERY_LIMITS.maxSqlBytes })
  @IsString()
  @IsNotEmpty()
  @MaxLength(QUERY_LIMITS.maxSqlBytes)
  sqlText!: string;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  shared?: boolean;
}

export class UpdateSavedQueryDto {
  @ApiPropertyOptional({ maxLength: 120 })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional({ maxLength: QUERY_LIMITS.maxSqlBytes })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(QUERY_LIMITS.maxSqlBytes)
  sqlText?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  shared?: boolean;
}

export class IdParamDto {
  @IsUUID() id!: string;
}
