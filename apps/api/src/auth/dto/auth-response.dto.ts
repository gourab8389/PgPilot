import { ApiProperty } from '@nestjs/swagger';
import { MembershipRole, OrganizationType } from '../../generated/prisma/client';

export class AuthUserDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty()
  email!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty()
  emailVerified!: boolean;
}

export class MembershipOrganizationDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty()
  slug!: string;

  @ApiProperty({ enum: OrganizationType })
  type!: OrganizationType;
}

export class MembershipDto {
  @ApiProperty({ type: MembershipOrganizationDto })
  organization!: MembershipOrganizationDto;

  @ApiProperty({ enum: MembershipRole })
  role!: MembershipRole;
}

export class MeDto extends AuthUserDto {
  @ApiProperty({ type: [MembershipDto] })
  memberships!: MembershipDto[];
}

export class MessageDto {
  @ApiProperty()
  message!: string;
}
