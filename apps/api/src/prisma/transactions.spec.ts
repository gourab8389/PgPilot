import { ConflictException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from './prisma.service';
import { isSerializationFailure, serializable } from './transactions';

function p2034(): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError('write conflict', {
    code: 'P2034',
    clientVersion: 'test',
  });
}

/** A Postgres 40001 surfacing through the pg driver adapter rather than as P2034. */
function wrapped40001(): Error {
  return Object.assign(new Error('could not serialize access'), {
    cause: { originalCode: '40001', kind: 'postgres' },
  });
}

function fakePrisma(results: (() => unknown)[]) {
  const $transaction = jest.fn(async () => {
    const next = results.shift();
    if (!next) throw new Error('unexpected call');
    return next();
  });
  return { prisma: { $transaction } as unknown as PrismaService, $transaction };
}

describe('isSerializationFailure', () => {
  it('recognizes P2034 and a wrapped Postgres 40001', () => {
    expect(isSerializationFailure(p2034())).toBe(true);
    expect(isSerializationFailure(wrapped40001())).toBe(true);
  });

  it('ignores other errors', () => {
    expect(isSerializationFailure(new Error('boom'))).toBe(false);
    expect(
      isSerializationFailure(
        new Prisma.PrismaClientKnownRequestError('unique', {
          code: 'P2002',
          clientVersion: 'test',
        }),
      ),
    ).toBe(false);
    expect(isSerializationFailure(null)).toBe(false);
  });
});

describe('serializable', () => {
  const noDelay = { backoffMs: () => 0 };

  it('runs the callback in a SERIALIZABLE transaction', async () => {
    const { prisma, $transaction } = fakePrisma([() => 'ok']);
    const fn = jest.fn();

    await expect(serializable(prisma, fn, noDelay)).resolves.toBe('ok');
    expect($transaction).toHaveBeenCalledWith(fn, {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
    });
  });

  it('retries once after a serialization conflict and returns the second result', async () => {
    const { prisma, $transaction } = fakePrisma([
      () => {
        throw p2034();
      },
      () => 'second try',
    ]);

    await expect(serializable(prisma, jest.fn(), noDelay)).resolves.toBe('second try');
    expect($transaction).toHaveBeenCalledTimes(2);
  });

  it('gives up after 2 attempts with a 409', async () => {
    const { prisma, $transaction } = fakePrisma([
      () => {
        throw wrapped40001();
      },
      () => {
        throw p2034();
      },
    ]);

    await expect(serializable(prisma, jest.fn(), noDelay)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect($transaction).toHaveBeenCalledTimes(2);
  });

  it('does not retry other errors', async () => {
    const failure = new Error('constraint');
    const { prisma, $transaction } = fakePrisma([
      () => {
        throw failure;
      },
    ]);

    await expect(serializable(prisma, jest.fn(), noDelay)).rejects.toBe(failure);
    expect($transaction).toHaveBeenCalledTimes(1);
  });

  it('waits a small random delay between attempts', async () => {
    const backoffMs = jest.fn(() => 0);
    const { prisma } = fakePrisma([
      () => {
        throw p2034();
      },
      () => 'ok',
    ]);

    await serializable(prisma, jest.fn(), { backoffMs });
    expect(backoffMs).toHaveBeenCalledTimes(1);
  });
});
