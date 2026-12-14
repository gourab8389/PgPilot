import { describe, expect, it } from 'vitest';
import { expiresLabel, formatBytes, hourInLocalTime, isActiveJob } from './format';

describe('formatBytes', () => {
  it('uses binary units', () => {
    expect(formatBytes(null)).toBe('—');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.0 MB');
    expect(formatBytes(1024 ** 3 * 1.2)).toBe('1.2 GB');
    expect(formatBytes(250 * 1024 ** 2)).toBe('250 MB');
  });
});

describe('expiresLabel', () => {
  const now = Date.parse('2026-11-04T12:00:00Z');
  it('describes how long is left', () => {
    expect(expiresLabel(null, now)).toBe('Never');
    expect(expiresLabel('2026-11-04T11:00:00Z', now)).toBe('Expired');
    expect(expiresLabel('2026-11-04T12:30:00Z', now)).toBe('in 30 min');
    expect(expiresLabel('2026-11-05T00:00:00Z', now)).toBe('in 12 h');
    expect(expiresLabel('2026-11-11T12:00:00Z', now)).toBe('in 7 days');
  });
});

describe('misc', () => {
  it('shows the UTC hour next to the local time', () => {
    expect(hourInLocalTime(3, 'en-US')).toMatch(/your time \(03:00 UTC\)$/);
    expect(hourInLocalTime(14, 'en-US')).toMatch(/\(14:00 UTC\)$/);
  });
  it('knows which jobs are still going', () => {
    expect(isActiveJob('PENDING')).toBe(true);
    expect(isActiveJob('RUNNING')).toBe(true);
    expect(isActiveJob('COMPLETED')).toBe(false);
  });
});
