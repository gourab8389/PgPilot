/** The authenticated principal attached to the request by JwtAuthGuard. */
export interface AuthenticatedUser {
  id: string;
}

/** Request metadata recorded with sessions, audit entries and email logs. */
export interface RequestContext {
  ip: string | null;
  userAgent: string | null;
  requestId?: string;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace -- Express exposes Request via this namespace
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
    }
  }
}
