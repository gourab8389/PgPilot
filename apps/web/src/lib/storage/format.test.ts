import { describe, expect, it } from 'vitest';
import {
  crumbs,
  fileKind,
  fromBytes,
  parentPrefix,
  parseMimeList,
  percent,
  toBytes,
} from './format';

describe('storage format helpers', () => {
  it('converts sizes both ways', () => {
    expect(toBytes('2', 'GB')).toBe(2 * 1024 ** 3);
    expect(toBytes('0.5', 'MB')).toBe(512 * 1024);
    expect(toBytes('  ', 'MB')).toBeNull();
    expect(() => toBytes('-1', 'MB')).toThrow();
    expect(() => toBytes('abc', 'MB')).toThrow();
    expect(fromBytes(null)).toEqual({ amount: '', unit: 'GB' });
    expect(fromBytes(2 * 1024 ** 3)).toEqual({ amount: '2', unit: 'GB' });
    expect(fromBytes(300 * 1024 ** 2)).toEqual({ amount: '300', unit: 'MB' });
  });

  it('parses a list of file types', () => {
    expect(parseMimeList('image/*, Application/PDF\ntext/plain')).toEqual([
      'image/*',
      'application/pdf',
      'text/plain',
    ]);
    expect(parseMimeList('')).toEqual([]);
  });

  it('computes a capped percentage', () => {
    expect(percent(50, 200)).toBe(25);
    expect(percent(300, 200)).toBe(100);
    expect(percent(5, null)).toBe(0);
  });

  it('knows previewable files', () => {
    expect(fileKind('Cat.PNG')).toBe('image');
    expect(fileKind('notes.md')).toBe('text');
    expect(fileKind('archive.zip')).toBe('other');
  });

  it('splits paths into folders', () => {
    expect(parentPrefix('a/b/c.txt')).toBe('a/b/');
    expect(parentPrefix('c.txt')).toBe('');
    expect(crumbs('a/b/')).toEqual([
      { name: 'a', prefix: 'a/' },
      { name: 'b', prefix: 'a/b/' },
    ]);
    expect(crumbs('')).toEqual([]);
  });
});
