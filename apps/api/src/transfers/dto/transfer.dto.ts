import { Type, Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsISO8601,
  Length,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  TRANSFER,
  TRANSFER_MODES,
  TRANSFER_TABLE_MODES,
  PROJECT_TIERS,
  PROJECT_ENVIRONMENTS,
  type TransferMode,
  type TransferTableMode,
  type TransferOptions,
  type ProjectTier,
  type ProjectEnvironment,
} from '@pg-pilot/types';
export class TransferSelectionDto {
  @ApiProperty() @IsString() @Length(1, 63) schema!: string;
  @ApiProperty() @IsString() @Length(1, 63) table!: string;
  @ApiProperty({ enum: TRANSFER_TABLE_MODES }) @IsIn(TRANSFER_TABLE_MODES) mode!: TransferTableMode;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 63) dateColumn?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @IsISO8601({ strict: true })
  @MaxLength(40)
  from?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @IsISO8601({ strict: true })
  @MaxLength(40)
  to?: string;
}
export class TransferOptionsDto implements TransferOptions {
  @ApiProperty({ enum: ['FAIL', 'SKIP', 'UPSERT'] })
  @IsIn(['FAIL', 'SKIP', 'UPSERT'])
  conflict: TransferOptions['conflict'] = 'FAIL';
  @ApiProperty({ enum: ['AUTO', 'REQUIRE_EXISTING'] })
  @IsIn(['AUTO', 'REQUIRE_EXISTING'])
  foreignKeys: TransferOptions['foreignKeys'] = 'AUTO';
  @ApiProperty() @IsInt() @Min(1) @Max(TRANSFER.maxBatchRows) batchRows: number =
    TRANSFER.batchRows;
  @ApiProperty()
  @IsInt()
  @Min(1024 * 1024)
  @Max(TRANSFER.maxBytesPerSecond)
  bytesPerSecond: number = TRANSFER.bytesPerSecond;
}
export class TransferNewProjectDto {
  @ApiProperty()
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Length(1, 64)
  name!: string;
  @ApiProperty({ enum: PROJECT_TIERS }) @IsIn(PROJECT_TIERS) tier!: ProjectTier;
  @ApiProperty({ enum: PROJECT_ENVIRONMENTS })
  @IsIn(PROJECT_ENVIRONMENTS)
  environment!: ProjectEnvironment;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) extraQuotaGb?: number;
}
export class TransferTargetDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) projectId?: string;
  @ApiPropertyOptional({ type: TransferNewProjectDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => TransferNewProjectDto)
  newProject?: TransferNewProjectDto;
}
export class CreateTransferDto {
  @ApiProperty({ enum: TRANSFER_MODES }) @IsIn(TRANSFER_MODES) mode!: TransferMode;
  @ApiProperty({ type: TransferTargetDto })
  @ValidateNested()
  @Type(() => TransferTargetDto)
  target!: TransferTargetDto;
  @ApiProperty({ type: [TransferSelectionDto] })
  @IsArray()
  @ArrayMaxSize(TRANSFER.maxTables)
  @ValidateNested({ each: true })
  @Type(() => TransferSelectionDto)
  tables!: TransferSelectionDto[];
  @ApiProperty({ type: TransferOptionsDto })
  @ValidateNested()
  @Type(() => TransferOptionsDto)
  options: TransferOptionsDto = new TransferOptionsDto();
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(64) confirmName?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() backupAcknowledged?: boolean;
}
export class ConfirmMoveDto {
  @ApiProperty() @IsString() @IsNotEmpty() @MaxLength(64) confirmName!: string;
  @ApiProperty() @IsBoolean() backupAcknowledged!: boolean;
}
