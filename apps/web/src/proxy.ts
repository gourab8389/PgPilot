import { NextResponse, type NextRequest } from 'next/server';
import { sanitizeReturnTo } from '@/lib/auth/return-to';
import { SESSION_HINT_COOKIE } from '@/lib/auth/session-hint';

/** Pages for signed-out users; a signed-in user is sent on to the app. */
const SIGNED_OUT_ONLY = new Set(['/login', '/signup', '/forgot-password']);

/**
 * Routing by the spx_s session hint (Next 16 proxy, formerly middleware). This is only a UX
 * shortcut: the API authorizes every request itself, so a forged hint grants nothing.
 * Everything not matched below (marketing pages, /docs, other auth pages) stays public.
 */
export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const hasSession = request.cookies.get(SESSION_HINT_COOKIE)?.value === '1';

  if (pathname.startsWith('/dashboard') && !hasSession) {
    const login = new URL('/login', request.url);
    login.searchParams.set('returnTo', `${pathname}${search}`);
    return NextResponse.redirect(login);
  }

  if (SIGNED_OUT_ONLY.has(pathname) && hasSession) {
    const target = sanitizeReturnTo(request.nextUrl.searchParams.get('returnTo'));
    return NextResponse.redirect(new URL(target, request.url));
  }

  return NextResponse.next();
}

export const config = {
  matcher: ['/dashboard/:path*', '/login', '/signup', '/forgot-password'],
};
