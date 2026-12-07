'use client';

import { useSearchParams } from 'next/navigation';
import { DEFAULT_RETURN_TO, sanitizeReturnTo } from './return-to';

/** The sanitized ?returnTo= of the current page (relative paths only). */
export function useReturnTo(fallback: string = DEFAULT_RETURN_TO): string {
  return sanitizeReturnTo(useSearchParams().get('returnTo'), fallback);
}

/** Appends ?returnTo= to an auth page link when the current page has a non-default one. */
export function useAuthLink(page: string): string {
  const returnTo = useSearchParams().get('returnTo');
  const safe = sanitizeReturnTo(returnTo, '');
  return safe ? `${page}?returnTo=${encodeURIComponent(safe)}` : page;
}
