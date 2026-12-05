import { randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { isUniqueViolation } from '../prisma/transactions';
import { SecretBox } from '../secrets/secret-box';

export interface ProjectSecretValue {
  /** The JWT signing secret (base64). Never logged or returned by an endpoint. */
  secret: string;
  /** Seconds since epoch of the last (re)generation: the stable `iat` of the API keys. */
  issuedAt: number;
}

const context = (projectId: string) => `jwt:${projectId}`;

/** Per-project JWT secret: 48 random bytes, stored only as AES-256-GCM ciphertext. */
@Injectable()
export class ProjectSecretsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly secrets: SecretBox,
  ) {}

  /** Returns the secret, creating it on first use (provisioning, or lazily for older projects). */
  async ensure(projectId: string): Promise<ProjectSecretValue> {
    const existing = await this.prisma.projectSecret.findUnique({ where: { projectId } });
    if (existing) return this.open(projectId, existing);

    const secret = randomBytes(48).toString('base64');
    const sealed = this.secrets.seal(secret, context(projectId));
    try {
      const created = await this.prisma.projectSecret.create({
        data: {
          projectId,
          jwtSecretCiphertext: sealed.ciphertext,
          jwtSecretKeyId: sealed.keyId,
        },
      });
      return this.open(projectId, created);
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      return this.open(
        projectId,
        await this.prisma.projectSecret.findUniqueOrThrow({ where: { projectId } }),
      );
    }
  }

  /** Replaces the secret; every key signed with the old one stops verifying. */
  async rotate(projectId: string): Promise<ProjectSecretValue> {
    await this.ensure(projectId);
    const secret = randomBytes(48).toString('base64');
    const sealed = this.secrets.seal(secret, context(projectId));
    const updated = await this.prisma.projectSecret.update({
      where: { projectId },
      data: {
        jwtSecretCiphertext: sealed.ciphertext,
        jwtSecretKeyId: sealed.keyId,
        rotatedAt: new Date(),
      },
    });
    return this.open(projectId, updated);
  }

  private open(
    projectId: string,
    row: {
      jwtSecretCiphertext: string;
      jwtSecretKeyId: string;
      createdAt: Date;
      rotatedAt: Date | null;
    },
  ): ProjectSecretValue {
    return {
      secret: this.secrets.open(
        { ciphertext: row.jwtSecretCiphertext, keyId: row.jwtSecretKeyId },
        context(projectId),
      ),
      issuedAt: Math.floor((row.rotatedAt ?? row.createdAt).getTime() / 1000),
    };
  }
}
