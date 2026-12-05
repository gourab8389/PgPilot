import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';
import { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } from '../orgs.constants';

/**
 * Cursor pagination used by every list endpoint: pass `nextCursor` from the previous page
 * as `cursor`. Results are ordered by id (UUIDv7, so roughly by creation time).
 */
export class CursorPageQueryDto {
  @ApiPropertyOptional({ description: '`nextCursor` from the previous page', format: 'uuid' })
  @IsOptional()
  @IsUUID()
  cursor?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: MAX_PAGE_SIZE, default: DEFAULT_PAGE_SIZE })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_PAGE_SIZE)
  limit: number = DEFAULT_PAGE_SIZE;
}

export interface CursorPage<T> {
  items: T[];
  nextCursor: string | null;
}

/** Splits a `take: limit + 1` result into a page and the cursor for the next one. */
export function toCursorPage<T, R>(
  rows: T[],
  limit: number,
  idOf: (row: T) => string,
  map: (row: T) => R,
): CursorPage<R> {
  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  const last = page.at(-1);
  return { items: page.map(map), nextCursor: hasMore && last ? idOf(last) : null };
}
