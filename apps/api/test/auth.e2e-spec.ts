/**
 * Full email + password auth flow against the dev infrastructure (Postgres + Redis).
 * Start it with `pnpm infra:up` and make sure apps/api/.env exists.
 */
import { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { hashToken } from '../src/auth/tokens/token.util';
import { PrismaService } from '../src/prisma/prisma.service';
import { cookieHeader, createE2eApp, Jar, jarFrom, ORIGIN, setCookies } from './support/e2e-app';
import { InMemoryMailService } from './support/in-memory-mail.service';

const GENERIC_LOGIN_ERROR = 'Invalid email or password';

describe('Auth (e2e)', () => {
  let app: NestExpressApplication;
  let mail: InMemoryMailService;
  let prisma: PrismaService;

  const email = `e2e-${Date.now()}@example.com`;
  const password = 'correct horse battery';
  const newPassword = 'a much better passphrase';

  const http = () => request(app.getHttpServer());
  const post = (path: string, jar?: Jar) => {
    const req = http().post(`/v1/auth${path}`).set('Origin', ORIGIN);
    return jar ? req.set('Cookie', cookieHeader(jar)) : req;
  };

  beforeAll(async () => {
    ({ app, mail } = await createE2eApp());
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app?.close();
  });

  it('GET /v1/auth/me without authentication returns 401', async () => {
    const res = await http().get('/v1/auth/me').expect(401);
    expect(res.body).toMatchObject({ statusCode: 401, error: 'Unauthorized' });
  });

  describe('full session lifecycle', () => {
    let signupJar: Jar;
    let loginJar: Jar;

    it('signs up, creating a personal organization, and sets secure session cookies', async () => {
      const res = await post('/signup').send({ name: 'Zoë Ångström', email, password }).expect(201);

      expect(res.body).toMatchObject({ email, name: 'Zoë Ångström', emailVerified: false });
      const cookies = setCookies(res);
      expect(cookies.spx_at?.attributes).toMatch(/Path=\//);
      expect(cookies.spx_at?.attributes).toMatch(/HttpOnly/);
      expect(cookies.spx_at?.attributes).toMatch(/SameSite=Lax/);
      expect(cookies.spx_rt?.attributes).toMatch(/Path=\/v1\/auth/);
      expect(cookies.spx_rt?.attributes).toMatch(/HttpOnly/);
      // The UI session hint is readable by JS and carries no secret.
      expect(cookies.spx_s?.value).toBe('1');
      expect(cookies.spx_s?.attributes).toMatch(/Path=\/(;|$)/);
      expect(cookies.spx_s?.attributes).toMatch(/SameSite=Lax/);
      expect(cookies.spx_s?.attributes).not.toMatch(/HttpOnly/);
      signupJar = jarFrom(res);

      // Only the SHA-256 hash of the refresh token is stored.
      const stored = await prisma.refreshToken.findMany({ where: { user: { email } } });
      expect(stored).toHaveLength(1);
      expect(stored[0]?.tokenHash).toBe(hashToken(signupJar.spx_rt ?? ''));
    });

    it('rejects a duplicate signup with 409', async () => {
      await post('/signup').send({ name: 'Someone Else', email, password }).expect(409);
    });

    it('returns the user and their OWNER membership from /me', async () => {
      const res = await http()
        .get('/v1/auth/me')
        .set('Cookie', cookieHeader(signupJar))
        .expect(200);

      expect(res.body).toMatchObject({ email, emailVerified: false });
      expect(res.body.memberships).toHaveLength(1);
      expect(res.body.memberships[0]).toMatchObject({
        role: 'OWNER',
        organization: { name: 'Zoë Ångström', type: 'PERSONAL' },
      });
      expect(res.body.memberships[0].organization.slug).toMatch(/^zoe-angstrom(-\d+)?$/);
    });

    it('verifies the email with the emailed single-use token', async () => {
      const token = await mail.waitForToken(email, '/verify-email');

      await post('/verify-email').send({ token }).expect(200);
      await post('/verify-email').send({ token }).expect(400);

      const me = await http().get('/v1/auth/me').set('Cookie', cookieHeader(signupJar)).expect(200);
      expect(me.body.emailVerified).toBe(true);
    });

    it('rejects a cookie-authenticated request from a foreign Origin (CSRF)', async () => {
      const res = await http()
        .post('/v1/auth/logout-all')
        .set('Origin', 'https://evil.example')
        .set('Cookie', cookieHeader(signupJar))
        .expect(403);
      expect(res.body.message).toBe('Cross-site request rejected');
    });

    it('logout-all revokes the existing access token immediately', async () => {
      await http().get('/v1/auth/me').set('Cookie', cookieHeader(signupJar)).expect(200);

      await post('/logout-all', signupJar).expect(204);

      const res = await http()
        .get('/v1/auth/me')
        .set('Authorization', `Bearer ${signupJar.spx_at ?? ''}`)
        .expect(401);
      expect(res.body.message).toBe('Invalid or expired access token');
    });

    it('logs out, clearing cookies and revoking the refresh token', async () => {
      const res = await post('/logout', signupJar).expect(204);

      const cleared = setCookies(res);
      expect(cleared.spx_at?.value).toBe('');
      expect(cleared.spx_rt?.value).toBe('');
      expect(cleared.spx_s?.value).toBe('');
      await post('/refresh', { spx_rt: signupJar.spx_rt ?? '' }).expect(401);
    });

    it('rejects a wrong password with the generic error', async () => {
      const res = await post('/login').send({ email, password: 'wrong password 123' }).expect(401);
      expect(res.body.message).toBe(GENERIC_LOGIN_ERROR);
    });

    it('logs in again', async () => {
      const res = await post('/login').send({ email, password }).expect(200);
      expect(res.body).toMatchObject({ email, emailVerified: true });
      loginJar = jarFrom(res);
      expect(loginJar.spx_s).toBe('1');

      // Issued after the logout-all above, so the revocation marker must not affect it.
      await http().get('/v1/auth/me').set('Cookie', cookieHeader(loginJar)).expect(200);
    });

    it('rotates the refresh token, and reuse of the old one kills the whole family', async () => {
      const oldRefresh = loginJar.spx_rt ?? '';
      const rotated = await post('/refresh', { spx_rt: oldRefresh }).expect(204);
      const newJar = jarFrom(rotated);
      expect(newJar.spx_rt).toBeDefined();
      expect(newJar.spx_rt).not.toBe(oldRefresh);

      // Reusing the rotated-out token is treated as theft...
      await post('/refresh', { spx_rt: oldRefresh }).expect(401);
      // ...so the legitimately rotated token is revoked as well.
      await post('/refresh', { spx_rt: newJar.spx_rt ?? '' }).expect(401);
    });

    it('forgot-password answers the same way for known and unknown emails', async () => {
      const known = await post('/forgot-password').send({ email }).expect(202);
      const unknown = await post('/forgot-password')
        .send({ email: `nobody-${Date.now()}@example.com` })
        .expect(202);
      expect(known.body).toEqual(unknown.body);
    });

    it('resets the password once, revoking every session', async () => {
      const session = jarFrom(await post('/login').send({ email, password }).expect(200));
      const token = await mail.waitForToken(email, '/reset-password');

      await post('/reset-password').send({ token, newPassword }).expect(200);
      await post('/reset-password')
        .send({ token, newPassword: 'yet another passphrase' })
        .expect(400);
      await post('/refresh', { spx_rt: session.spx_rt ?? '' }).expect(401);
    });

    it('rejects the old password and accepts the new one', async () => {
      const old = await post('/login').send({ email, password }).expect(401);
      expect(old.body.message).toBe(GENERIC_LOGIN_ERROR);

      await post('/login').send({ email, password: newPassword }).expect(200);
    });
  });
});
