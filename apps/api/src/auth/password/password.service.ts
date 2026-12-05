import { randomBytes } from 'node:crypto';
import { BadRequestException, Injectable, OnModuleInit } from '@nestjs/common';
import { hash, verify } from '@node-rs/argon2';
import { passwordPolicyViolations } from './password.policy';

@Injectable()
export class PasswordService implements OnModuleInit {
  /** Hash of a random secret, verified against when the account does not exist to equalize timing. */
  private dummyHash = '';

  async onModuleInit(): Promise<void> {
    this.dummyHash = await this.hash(randomBytes(32).toString('base64url'));
  }

  /** Throws 400 listing every broken rule. */
  assertAcceptable(password: string, email: string): void {
    const violations = passwordPolicyViolations(password, email);
    if (violations.length) throw new BadRequestException(violations);
  }

  /** argon2id with the library defaults (OWASP-recommended m=19 MiB, t=2, p=1). */
  hash(password: string): Promise<string> {
    return hash(password);
  }

  async verify(passwordHash: string, password: string): Promise<boolean> {
    try {
      return await verify(passwordHash, password);
    } catch {
      return false;
    }
  }

  /** Performs a real argon2 verification that always fails. */
  async verifyDummy(password: string): Promise<void> {
    await this.verify(this.dummyHash, password);
  }
}
