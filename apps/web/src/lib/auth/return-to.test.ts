import { describe, expect, it } from 'vitest';
import { DEFAULT_RETURN_TO, sanitizeReturnTo, withReturnTo } from './return-to';

describe('sanitizeReturnTo', () => {
  it.each([
    ['/dashboard', '/dashboard'],
    ['/dashboard/acme?tab=members#top', '/dashboard/acme?tab=members#top'],
    ['/accept-invite?token=abc_DEF-123', '/accept-invite?token=abc_DEF-123'],
    ['/', '/'],
  ])('accepts the relative path %s', (input, expected) => {
    expect(sanitizeReturnTo(input)).toBe(expected);
  });

  it.each([
    ['protocol-relative URL', '//evil.com'],
    ['protocol-relative URL with path', '//evil.com/dashboard'],
    ['backslash trick', '/\\evil.com'],
    ['backslash anywhere', '/dashboard\\..\\evil'],
    ['absolute https URL', 'https://x'],
    ['absolute http URL', 'http://evil.com/dashboard'],
    ['javascript: URL', 'javascript:alert(1)'],
    ['data: URL', 'data:text/html,<script>alert(1)</script>'],
    ['tab that browsers strip', '/\t/evil.com'],
    ['newline', '/dash\nboard'],
    ['space', '/ /evil.com'],
    ['missing leading slash', 'dashboard'],
    ['empty string', ''],
    ['triple slash', '///evil.com'],
  ])('rejects a %s', (_label, input) => {
    expect(sanitizeReturnTo(input)).toBe(DEFAULT_RETURN_TO);
  });

  it('rejects non-strings and absurdly long values', () => {
    expect(sanitizeReturnTo(undefined)).toBe(DEFAULT_RETURN_TO);
    expect(sanitizeReturnTo(null)).toBe(DEFAULT_RETURN_TO);
    expect(sanitizeReturnTo(['/dashboard'])).toBe(DEFAULT_RETURN_TO);
    expect(sanitizeReturnTo(`/${'a'.repeat(3000)}`)).toBe(DEFAULT_RETURN_TO);
  });

  it('uses the given fallback', () => {
    expect(sanitizeReturnTo('//evil.com', '/login')).toBe('/login');
  });

  it('normalizes dot segments without escaping the origin', () => {
    expect(sanitizeReturnTo('/a/../dashboard')).toBe('/dashboard');
  });
});

describe('withReturnTo', () => {
  it('encodes a safe path and drops an unsafe one', () => {
    expect(withReturnTo('/login', '/dashboard/acme')).toBe('/login?returnTo=%2Fdashboard%2Facme');
    expect(withReturnTo('/login', '//evil.com')).toBe('/login');
  });
});
