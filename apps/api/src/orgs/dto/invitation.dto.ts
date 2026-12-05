import { ApiProperty } from '@nestjs/swagger';
import { type OrgRole } from '@pg-pilot/types';
import { Transform } from 'class-transformer';
import { IsEmail, IsIn, IsNotEmpty, IsString, MaxLength } from 'class-validator';
import { OrganizationType } from '../../generated/prisma/client';

/** Roles an invitation may grant; OWNER is only ever granted by transfer-ownership. */
export const INVITABLE_ROLES = [
  'ADMIN',
  'DEVELOPER',
  'VIEWER',
] as const satisfies readonly OrgRole[];
export type InvitableRole = (typeof INVITABLE_ROLES)[number];

export class CreateInvitationDto {
  @ApiProperty({ example: 'grace@example.com' })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsEmail()
  @MaxLength(254)
  email!: string;

  @ApiProperty({ enum: INVITABLE_ROLES })
  @IsIn(INVITABLE_ROLES)
  role!: InvitableRole;
}

export class InvitationTokenDto {
  @ApiProperty({ description: 'Token from the invitation link' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(256)
  token!: string;
}

class InviterDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty()
  name!: string;
}

export class InvitationDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty()
  email!: string;

  @ApiProperty({ enum: INVITABLE_ROLES })
  role!: OrgRole;

  @ApiProperty({ type: InviterDto })
  invitedBy!: InviterDto;

  @ApiProperty()
  expiresAt!: Date;

  @ApiProperty()
  createdAt!: Date;
}

/** Public preview: deliberately no ids and no email addresses. */
export class InvitationPreviewDto {
  @ApiProperty()
  organizationName!: string;

  @ApiProperty({ enum: INVITABLE_ROLES })
  role!: OrgRole;

  @ApiProperty()
  inviterName!: string;
}

class AcceptedOrganizationDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty()
  slug!: string;

  @ApiProperty({ enum: OrganizationType })
  type!: OrganizationType;
}

export class AcceptedInvitationDto {
  @ApiProperty({ type: AcceptedOrganizationDto })
  organization!: AcceptedOrganizationDto;

  @ApiProperty({ enum: INVITABLE_ROLES })
  role!: OrgRole;
}
