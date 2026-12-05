import { BadRequestException } from '@nestjs/common';
import { hasControlChars, STORAGE } from '@pg-pilot/types';

/**
 * The size the engine enforces for one bucket: the bucket's own limit, but never more than what
 * is left of the project's plan total after its other buckets. Below the current size the
 * engine refuses every further write while deletes still work.
 */
export function engineQuota(input: {
  limitBytes: number | null;
  planTotalBytes: number;
  otherBucketsBytes: number;
}): number {
  const remaining = Math.max(input.planTotalBytes - input.otherBucketsBytes, 0);
  return Math.min(input.limitBytes ?? Number.POSITIVE_INFINITY, remaining);
}

/**
 * Whether `size` more bytes fit: in the bucket limit and in the plan total. This is the
 * check done before an upload URL is signed (the engine quota is the second line).
 */
export function uploadFits(input: {
  size: number;
  bucketBytes: number;
  bucketLimitBytes: number | null;
  projectBytes: number;
  planTotalBytes: number;
}): { ok: true } | { ok: false; reason: 'bucket' | 'plan' } {
  if (input.bucketLimitBytes !== null && input.bucketBytes + input.size > input.bucketLimitBytes) {
    return { ok: false, reason: 'bucket' };
  }
  if (input.projectBytes + input.size > input.planTotalBytes) return { ok: false, reason: 'plan' };
  return { ok: true };
}

/**
 * Object keys come from users. No leading slash, no "." or ".." segments, no empty segments,
 * no control characters, at most 1024 bytes. A trailing slash marks a folder.
 */
export function normalizeObjectKey(raw: string, options: { folder?: boolean } = {}): string {
  if (typeof raw !== 'string' || raw.length === 0) throw new BadRequestException('Path is required');
  if (hasControlChars(raw) || raw.includes('\\')) {
    throw new BadRequestException('Path contains characters that are not allowed');
  }
  const trailing = raw.endsWith('/');
  const parts = raw.split('/');
  if (trailing) parts.pop();
  if (parts.some((part) => part === '' || part === '.' || part === '..')) {
    throw new BadRequestException('Path may not be empty, absolute, or contain "." or ".." segments');
  }
  const key = parts.join('/') + (options.folder ? '/' : '');
  if (trailing && !options.folder) {
    throw new BadRequestException('A file name cannot end with "/"');
  }
  if (Buffer.byteLength(key, 'utf8') > STORAGE.maxKeyLength) {
    throw new BadRequestException(`Path is longer than ${STORAGE.maxKeyLength} bytes`);
  }
  return key;
}

/** A listing prefix: empty, or a folder path ending in "/", or a partial name for searching. */
export function normalizePrefix(raw: string | undefined): string {
  const prefix = raw ?? '';
  if (prefix === '') return '';
  if (
    hasControlChars(prefix) ||
    prefix.includes('\\') ||
    prefix.startsWith('/') ||
    prefix.includes('//')
  ) {
    throw new BadRequestException('Prefix contains characters that are not allowed');
  }
  if (prefix.split('/').some((part) => part === '.' || part === '..')) {
    throw new BadRequestException('Prefix may not contain "." or ".." segments');
  }
  if (Buffer.byteLength(prefix, 'utf8') > STORAGE.maxKeyLength) {
    throw new BadRequestException('Prefix is too long');
  }
  return prefix;
}

/** Number of multipart parts for a file. */
export function partCount(size: number): number {
  return Math.max(1, Math.ceil(size / STORAGE.partSizeBytes));
}

/** The exact size of part `partNumber` (1-based) of a `size` bytes file. */
export function partLength(size: number, partNumber: number): number {
  const start = (partNumber - 1) * STORAGE.partSizeBytes;
  return Math.max(0, Math.min(STORAGE.partSizeBytes, size - start));
}
