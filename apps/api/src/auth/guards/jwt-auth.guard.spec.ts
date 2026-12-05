import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';
import { AccessTokenRevocationService } from '../session/access-token-revocation.service';
import { JwtAuthGuard } from './jwt-auth.guard';

describe('JwtAuthGuard', () => {
  const jwt = new JwtService({
    secret: 'x'.repeat(32),
    signOptions: { algorithm: 'HS256', expiresIn: 900 },
    verifyOptions: { algorithms: ['HS256'] },
  });
  const reflector = { getAllAndOverride: () => false } as unknown as Reflector;

  function contextFor(req: Partial<Request>): ExecutionContext {
    return {
      getType: () => 'http',
      getHandler: () => undefined,
      getClass: () => undefined,
      switchToHttp: () => ({ getRequest: () => req }),
    } as unknown as ExecutionContext;
  }

  function bearerRequest(token: string): Partial<Request> {
    return {
      cookies: {},
      get: ((name: string) =>
        name === 'authorization' ? `Bearer ${token}` : undefined) as Request['get'],
    };
  }

  it('accepts a valid token that is not revoked and attaches the user', async () => {
    const revocation = { isRevoked: jest.fn().mockResolvedValue(false) };
    const guard = new JwtAuthGuard(
      reflector,
      jwt,
      revocation as unknown as AccessTokenRevocationService,
    );
    const iat = Date.now() / 1000;
    const req = bearerRequest(await jwt.signAsync({ sub: 'user-1', iat }));

    await expect(guard.canActivate(contextFor(req))).resolves.toBe(true);
    expect(req.user).toEqual({ id: 'user-1' });
    expect(revocation.isRevoked).toHaveBeenCalledWith('user-1', iat);
  });

  it('rejects a token issued before the user revoked their sessions', async () => {
    const revocation = { isRevoked: jest.fn().mockResolvedValue(true) };
    const guard = new JwtAuthGuard(
      reflector,
      jwt,
      revocation as unknown as AccessTokenRevocationService,
    );
    const req = bearerRequest(await jwt.signAsync({ sub: 'user-1', iat: Date.now() / 1000 }));

    await expect(guard.canActivate(contextFor(req))).rejects.toBeInstanceOf(UnauthorizedException);
    expect(req.user).toBeUndefined();
  });
});
