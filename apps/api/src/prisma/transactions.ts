import { ConflictException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from './prisma.service';

/** Prisma error codes this app reacts to. */
export function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

/** Postgres SQLSTATE for "could not serialize access" (serialization failure). */
const PG_SERIALIZATION_FAILURE = '40001';

/**
 * True for a serialization conflict: Prisma's P2034, or the raw Postgres 40001 when it arrives
 * wrapped by the pg driver adapter instead.
 */
export function isSerializationFailure(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034') return true;
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current && typeof current === 'object' && !seen.has(current)) {
    seen.add(current);
    const record = current as Record<string, unknown>;
    if (
      record.code === PG_SERIALIZATION_FAILURE ||
      record.originalCode === PG_SERIALIZATION_FAILURE
    ) {
      return true;
    }
    current =
      record.cause ?? (record.meta as Record<string, unknown> | undefined)?.driverAdapterError;
  }
  return false;
}

export interface SerializableOptions {
  /** Total attempts including the first one. */
  maxAttempts?: number;
  /** Delay before a retry, in ms; defaults to 10-50 ms of random jitter. */
  backoffMs?: () => number;
}

const defaultBackoff = () => 10 + Math.random() * 40;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Runs `fn` in a SERIALIZABLE transaction, for invariants that span rows (e.g. "an organization
 * keeps at least one owner"). On a serialization conflict it retries once after a short random
 * delay (2 attempts in total); if the conflict persists it surfaces as 409 instead of silently
 * breaking the invariant. `fn` must have no side effects outside the transaction.
 */
export async function serializable<T>(
  prisma: PrismaService,
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
  { maxAttempts = 2, backoffMs = defaultBackoff }: SerializableOptions = {},
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await prisma.$transaction(fn, {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      });
    } catch (error) {
      if (!isSerializationFailure(error)) throw error;
      if (attempt >= maxAttempts) {
        throw new ConflictException('This was changed concurrently; please retry');
      }
      await sleep(backoffMs());
    }
  }
}
