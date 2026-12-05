import { BadRequestException } from '@nestjs/common';
import { BUCKET_NAME_PATTERN, mimeAllowed, STORAGE } from '@pg-pilot/types';
import {
  engineQuota,
  normalizeObjectKey,
  normalizePrefix,
  partCount,
  partLength,
  uploadFits,
} from './storage-rules';

const MB = 1024 * 1024;

describe('engineQuota', () => {
  it('is the bucket limit when the plan has room', () => {
    expect(engineQuota({ limitBytes: 10 * MB, planTotalBytes: 100 * MB, otherBucketsBytes: 5 * MB })).toBe(
      10 * MB,
    );
  });
  it('is what is left of the plan when that is smaller or there is no limit', () => {
    expect(engineQuota({ limitBytes: 90 * MB, planTotalBytes: 100 * MB, otherBucketsBytes: 60 * MB })).toBe(
      40 * MB,
    );
    expect(engineQuota({ limitBytes: null, planTotalBytes: 100 * MB, otherBucketsBytes: 30 * MB })).toBe(
      70 * MB,
    );
  });
  it('never goes below zero when the plan is already used up', () => {
    expect(engineQuota({ limitBytes: null, planTotalBytes: 100 * MB, otherBucketsBytes: 130 * MB })).toBe(0);
  });
});

describe('uploadFits', () => {
  const base = { bucketBytes: 5, bucketLimitBytes: 10, projectBytes: 5, planTotalBytes: 100 };
  it('accepts what fits', () => expect(uploadFits({ ...base, size: 5 })).toEqual({ ok: true }));
  it('refuses over the bucket limit', () =>
    expect(uploadFits({ ...base, size: 6 })).toEqual({ ok: false, reason: 'bucket' }));
  it('refuses over the plan total', () =>
    expect(uploadFits({ ...base, bucketLimitBytes: null, size: 96 })).toEqual({
      ok: false,
      reason: 'plan',
    }));
});

describe('normalizeObjectKey', () => {
  it('accepts nested names, unicode and spaces', () => {
    expect(normalizeObjectKey('a/b c/ü.txt')).toBe('a/b c/ü.txt');
    expect(normalizeObjectKey('x/y', { folder: true })).toBe('x/y/');
    expect(normalizeObjectKey('x/y/', { folder: true })).toBe('x/y/');
  });
  it.each([
    '',
    '/abs',
    'a//b',
    '../x',
    'a/../b',
    'a/./b',
    'dir/',
    'back\\slash',
    'nul\u0000',
    'new\nline',
    'x'.repeat(STORAGE.maxKeyLength + 1),
  ])('rejects %j', (value) => {
    expect(() => normalizeObjectKey(value)).toThrow(BadRequestException);
  });
});

describe('normalizePrefix', () => {
  it('accepts empty, folders and partial names', () => {
    expect(normalizePrefix(undefined)).toBe('');
    expect(normalizePrefix('docs/')).toBe('docs/');
    expect(normalizePrefix('docs/rep')).toBe('docs/rep');
  });
  it.each(['/x', 'a//b', '../x', 'a/../b', 'a\\b'])('rejects %j', (value) => {
    expect(() => normalizePrefix(value)).toThrow(BadRequestException);
  });
});

describe('multipart sizes', () => {
  it('splits into full parts and a smaller last one', () => {
    const size = 40 * MB;
    expect(partCount(size)).toBe(3);
    expect([1, 2, 3].map((n) => partLength(size, n))).toEqual([16 * MB, 16 * MB, 8 * MB]);
    expect(partLength(size, 4)).toBe(0);
  });
});

describe('bucket names and mime rules', () => {
  it.each(['abc', 'my-bucket', 'a1b', 'x'.repeat(40)])('accepts %s', (name) => {
    expect(BUCKET_NAME_PATTERN.test(name)).toBe(true);
  });
  it.each(['ab', '-abc', 'abc-', 'AbC', 'a_c', 'x'.repeat(41), 'a b'])('rejects %s', (name) => {
    expect(BUCKET_NAME_PATTERN.test(name)).toBe(false);
  });
  it('matches mime types and wildcards, any when the list is empty', () => {
    expect(mimeAllowed([], 'text/plain')).toBe(true);
    expect(mimeAllowed(['image/*'], 'image/png')).toBe(true);
    expect(mimeAllowed(['image/*'], 'text/plain')).toBe(false);
    expect(mimeAllowed(['application/pdf'], 'application/pdf; charset=x')).toBe(true);
    expect(mimeAllowed(['application/pdf'], 'application/json')).toBe(false);
  });
});
