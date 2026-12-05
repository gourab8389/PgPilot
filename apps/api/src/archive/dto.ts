import { Type, Transform } from 'class-transformer';
import {
  ArrayMinSize,
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { ARCHIVE, type ArchiveSchedulePreset, type TransferMode } from '@pg-pilot/types';
import {
  TransferSelectionDto,
  TransferTargetDto,
  TransferOptionsDto,
} from '../transfers/dto/transfer.dto';
export class ArchiveOptionsDto extends TransferOptionsDto {
  @IsIn(['FAIL', 'SKIP', 'UPSERT'])
  override conflict: 'FAIL' | 'SKIP' | 'UPSERT' = 'SKIP';
  @IsBoolean() autoRaiseTarget = false;
  @IsInt() @Min(0) @Max(1000) maxExtraQuotaGb = 0;
}
export class ArchiveRuleDto {
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Length(1, 80)
  name!: string;
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => TransferSelectionDto)
  selections!: TransferSelectionDto[];
  @IsInt() @Min(0) @Max(36500) olderThanDays!: number;
  @IsOptional() @IsInt() @Min(1) @Max(36500) newerThanDays?: number;
  @IsIn(['DAILY', 'WEEKLY', 'MONTHLY']) schedulePreset!: ArchiveSchedulePreset;
  @IsInt() @Min(0) @Max(23) hourUtc!: number;
  @IsOptional() @IsInt() @Min(0) @Max(6) dayOfWeek?: number;
  @IsOptional() @IsInt() @Min(1) @Max(28) dayOfMonth?: number;
  @IsIn(['COPY', 'MOVE']) mode!: TransferMode;
  @ValidateNested() @Type(() => TransferTargetDto) target!: TransferTargetDto;
  @ValidateNested() @Type(() => ArchiveOptionsDto) options: ArchiveOptionsDto =
    new ArchiveOptionsDto();
  @IsInt() @Min(1) @Max(ARCHIVE.maxRowsPerRun) maxRowsPerRun = ARCHIVE.maxRowsPerRun;
  @IsBoolean() enabled = true;
  @IsOptional() @IsString() @Length(1, 64) previewToken?: string;
  @IsOptional() @IsString() @Length(1, 64) confirmName?: string;
  @IsOptional() @IsBoolean() backupAcknowledged?: boolean;
}
