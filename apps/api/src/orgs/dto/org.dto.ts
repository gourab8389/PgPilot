import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ORG_ROLES, PERMISSIONS, type OrgRole, type Permission } from '@pg-pilot/types';
import { Transform } from 'class-transformer';
import { IsNotEmpty, IsOptional, IsString, IsUUID, Length, Matches } from 'class-validator';
import { OrganizationType } from '../../generated/prisma/client';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const toLowerTrimmed = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toLowerCase() : value;

export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SLUG_RULES = 'lowercase letters, digits and single hyphens, 3-40 characters';

export class CreateOrgDto {
  @ApiProperty({ example: 'Acme Analytics', maxLength: 100 })
  @Transform(trim)
  @IsString()
  @Length(1, 100)
  name!: string;

  @ApiPropertyOptional({
    example: 'acme-analytics',
    description: `Generated from name if omitted; ${SLUG_RULES}`,
  })
  @IsOptional()
  @Transform(toLowerTrimmed)
  @IsString()
  @Length(3, 40)
  @Matches(SLUG_PATTERN, { message: `slug must contain ${SLUG_RULES}` })
  slug?: string;
}

export class UpdateOrgDto {
  @ApiPropertyOptional({ maxLength: 100 })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(1, 100)
  name?: string;

  @ApiPropertyOptional({ description: SLUG_RULES })
  @IsOptional()
  @Transform(toLowerTrimmed)
  @IsString()
  @Length(3, 40)
  @Matches(SLUG_PATTERN, { message: `slug must contain ${SLUG_RULES}` })
  slug?: string;
}

export class DeleteOrgDto {
  @ApiProperty({ description: 'Must equal the organization name exactly' })
  @IsString()
  @IsNotEmpty()
  confirmName!: string;
}

export class TransferOwnershipDto {
  @ApiProperty({ format: 'uuid', description: 'An existing member; you become ADMIN' })
  @IsUUID()
  newOwnerUserId!: string;
}

export class OrgSummaryDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty()
  slug!: string;

  @ApiProperty({ enum: OrganizationType })
  type!: OrganizationType;

  @ApiProperty({ enum: ORG_ROLES, description: "The caller's role" })
  role!: OrgRole;

  @ApiProperty()
  createdAt!: Date;
}

export class OrgDetailDto extends OrgSummaryDto {
  @ApiProperty({ enum: PERMISSIONS, isArray: true, description: "The caller's permissions" })
  permissions!: Permission[];

  @ApiProperty()
  memberCount!: number;
}
