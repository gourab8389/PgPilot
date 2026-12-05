import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString } from 'class-validator';

/** Typed confirmation for rotating credentials: the exact project name. */
export class ConfirmProjectNameDto {
  @ApiProperty({ description: 'Must equal the project name exactly' })
  @IsString()
  @IsNotEmpty()
  confirmName!: string;
}

export class ConnectionInfoDto {
  @ApiProperty() host!: string;
  @ApiProperty() pooledPort!: number;
  @ApiProperty() sessionPort!: number;
  @ApiProperty() database!: string;
  @ApiProperty() role!: string;
  @ApiProperty({ example: 'require' }) sslMode!: string;
  @ApiProperty({ example: 'India' }) region!: string;
  @ApiProperty({ description: 'False while the password is masked' }) passwordRevealed!: boolean;
  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description: 'pooled/session -> format -> connection string',
  })
  strings!: Record<string, Record<string, string>>;
}

export class ApiKeysDto {
  @ApiProperty() projectUrl!: string;
  @ApiProperty() anonKey!: string;
  @ApiProperty({ description: 'Masked unless revealed' }) serviceRoleKey!: string;
  @ApiProperty() serviceRoleRevealed!: boolean;
}
