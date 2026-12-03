/** Slug helpers shared by the API (org and project slugs) and the web app (live previews). */
export const MAX_SLUG_LENGTH = 40;

/** Converts a display name into a URL-safe slug ("José Smith!" -> "jose-smith"). */
export function slugify(input: string): string {
  const slug = input
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, MAX_SLUG_LENGTH)
    .replace(/^-+|-+$/g, '');
  return slug || 'user';
}

/** Returns `base`, or `base-2`, `base-3`, ... whichever is first not in `taken`. */
export function nextAvailableSlug(base: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  if (!used.has(base)) return base;
  for (let suffix = 2; ; suffix++) {
    const candidate = `${base}-${suffix}`;
    if (!used.has(candidate)) return candidate;
  }
}
