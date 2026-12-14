export const SIZE_UNITS = { MB: 1024 ** 2, GB: 1024 ** 3 } as const;
export type SizeUnit = keyof typeof SIZE_UNITS;

/** "2" + "GB" -> bytes. Empty input means no limit (null). Throws on nonsense. */
export function toBytes(amount: string, unit: SizeUnit): number | null {
  const text = amount.trim();
  if (text === '') return null;
  const value = Number(text);
  if (!Number.isFinite(value) || value <= 0) throw new Error('Enter a size greater than zero');
  return Math.round(value * SIZE_UNITS[unit]);
}

/** Bytes back into the form's amount and unit. */
export function fromBytes(bytes: number | null): { amount: string; unit: SizeUnit } {
  if (bytes === null) return { amount: '', unit: 'GB' };
  if (bytes >= SIZE_UNITS.GB && bytes % (SIZE_UNITS.GB / 1024) === 0) {
    return { amount: String(+(bytes / SIZE_UNITS.GB).toFixed(3)), unit: 'GB' };
  }
  return { amount: String(+(bytes / SIZE_UNITS.MB).toFixed(3)), unit: 'MB' };
}

/** "image/*, application/pdf" -> ["image/*", "application/pdf"] */
export function parseMimeList(text: string): string[] {
  return text
    .split(/[\s,]+/)
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);
}

export const BUCKET_NAME_RULE = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;

/** Share of the limit used, 0 to 100, for progress bars. */
export function percent(used: number, limit: number | null): number {
  if (limit === null || limit <= 0) return 0;
  return Math.min(100, Math.round((used / limit) * 100));
}

export type FileKind = 'image' | 'text' | 'other';

const IMAGE = /\.(png|jpe?g|gif|webp|avif|svg|bmp|ico)$/i;
const TEXT = /\.(txt|md|json|csv|log|ya?ml|xml|html?|css|js|ts|tsx|jsx|sql|sh|env|toml|ini)$/i;

export function fileKind(name: string): FileKind {
  if (IMAGE.test(name)) return 'image';
  if (TEXT.test(name)) return 'text';
  return 'other';
}

/** The folder part of a key: "a/b/c.txt" -> "a/b/". */
export function parentPrefix(key: string): string {
  const index = key.lastIndexOf('/');
  return index === -1 ? '' : key.slice(0, index + 1);
}

/** Breadcrumb segments of a prefix: "a/b/" -> [{name:"a",prefix:"a/"},{name:"b",prefix:"a/b/"}] */
export function crumbs(prefix: string): { name: string; prefix: string }[] {
  const parts = prefix.split('/').filter(Boolean);
  return parts.map((name, index) => ({ name, prefix: `${parts.slice(0, index + 1).join('/')}/` }));
}
