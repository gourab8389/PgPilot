import { describe, expect, it } from 'vitest';
import { ApiError, isApiError, parseApiError } from './errors';

describe('parseApiError', () => {
  it('parses the API error shape with a single message', () => {
    const error = parseApiError(401, {
      statusCode: 401,
      error: 'Unauthorized',
      message: 'Invalid email or password',
      requestId: 'req-1',
      timestamp: '2026-10-27T10:00:00.000Z',
    });

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      status: 401,
      error: 'Unauthorized',
      messages: ['Invalid email or password'],
      message: 'Invalid email or password',
      requestId: 'req-1',
      timestamp: '2026-10-27T10:00:00.000Z',
      retryAfterSeconds: null,
    });
  });

  it('keeps every validation message from an array', () => {
    const error = parseApiError(400, {
      statusCode: 400,
      error: 'Bad Request',
      message: ['email must be an email', 'password is too short'],
      requestId: null,
      timestamp: '2026-10-27T10:00:00.000Z',
    });

    expect(error.messages).toEqual(['email must be an email', 'password is too short']);
    expect(error.message).toBe('email must be an email');
    expect(error.requestId).toBeNull();
  });

  it('reads Retry-After in seconds or as an HTTP date', () => {
    expect(parseApiError(429, { message: 'Too many' }, '42').retryAfterSeconds).toBe(42);
    const inTenSeconds = new Date(Date.now() + 10_000).toUTCString();
    const fromDate = parseApiError(429, { message: 'Too many' }, inTenSeconds).retryAfterSeconds;
    expect(fromDate).toBeGreaterThanOrEqual(8);
    expect(fromDate).toBeLessThanOrEqual(10);
    expect(parseApiError(429, { message: 'Too many' }, 'soon').retryAfterSeconds).toBeNull();
  });

  it('falls back to a generic message for non-JSON or malformed bodies', () => {
    for (const body of [null, 'Bad Gateway', 42, { message: '' }, { message: [1, 2] }]) {
      const error = parseApiError(502, body);
      expect(error.status).toBe(502);
      expect(error.messages).toEqual(['Something went wrong. Please try again.']);
    }
  });

  it('prefers the HTTP status when the body has no statusCode', () => {
    expect(parseApiError(503, { message: 'down' }).status).toBe(503);
  });
});

describe('isApiError', () => {
  it('matches by status when given', () => {
    const error = parseApiError(409, { message: 'Conflict' });
    expect(isApiError(error)).toBe(true);
    expect(isApiError(error, 409)).toBe(true);
    expect(isApiError(error, 400)).toBe(false);
    expect(isApiError(new Error('x'))).toBe(false);
  });
});
