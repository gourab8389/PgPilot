import { nextAvailableSlug, slugify } from './slug.util';

describe('slugify', () => {
  it('lowercases, strips accents and joins words with hyphens', () => {
    expect(slugify('Zoë Ångström')).toBe('zoe-angstrom');
    expect(slugify('  Ada   Lovelace!! ')).toBe('ada-lovelace');
  });

  it('falls back to "user" when nothing usable remains', () => {
    expect(slugify('李小龍')).toBe('user');
    expect(slugify('---')).toBe('user');
  });

  it('caps the length without leaving a trailing hyphen', () => {
    const slug = slugify(`${'a'.repeat(39)} b`);
    expect(slug.length).toBeLessThanOrEqual(40);
    expect(slug.endsWith('-')).toBe(false);
  });
});

describe('nextAvailableSlug', () => {
  it('returns the base slug when free', () => {
    expect(nextAvailableSlug('ada', ['ada-lovelace'])).toBe('ada');
  });

  it('adds the lowest free numeric suffix on collision', () => {
    expect(nextAvailableSlug('ada', ['ada'])).toBe('ada-2');
    expect(nextAvailableSlug('ada', ['ada', 'ada-2', 'ada-4'])).toBe('ada-3');
  });
});
