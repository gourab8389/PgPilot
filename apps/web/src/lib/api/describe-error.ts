import { EMAIL_VERIFICATION_REQUIRED_MESSAGE } from '@pg-pilot/types';
import { isApiError } from './errors';

/** A user-facing sentence for any error thrown by the API client. */
export function describeError(error: unknown): string {
  if (isApiError(error, 429)) {
    const seconds = error.retryAfterSeconds;
    return seconds
      ? `Too many attempts. Please try again in ${seconds} second${seconds === 1 ? '' : 's'}.`
      : 'Too many attempts. Please wait a minute and try again.';
  }
  if (isApiError(error)) return error.messages.join(' ');
  if (error instanceof TypeError) {
    return 'Could not reach PG Pilot. Check your connection and try again.';
  }
  return 'Something went wrong. Please try again.';
}

/** True for the API's "verify your email first" 403. */
export function isVerificationRequired(error: unknown): boolean {
  return isApiError(error, 403) && error.messages.includes(EMAIL_VERIFICATION_REQUIRED_MESSAGE);
}
