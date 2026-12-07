import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ACCENTS } from './accents';

/** OKLCH -> relative luminance (WCAG 2.x) via linear sRGB, clamped to the sRGB gamut. */
function luminance([l, c, h]: number[]): number {
  const a = (c ?? 0) * Math.cos(((h ?? 0) * Math.PI) / 180);
  const b = (c ?? 0) * Math.sin(((h ?? 0) * Math.PI) / 180);
  const L = l ?? 0;
  const l3 = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m3 = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s3 = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const clamp = (x: number) => Math.min(1, Math.max(0, x));
  const r = clamp(4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3);
  const g = clamp(-1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3);
  const bl = clamp(-0.0041960863 * l3 - 0.7034186147 * m3 + 1.707614701 * s3);
  return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
}

function contrast(x: number[], y: number[]): number {
  const [hi, lo] = [luminance(x), luminance(y)].sort((p, q) => q - p);
  return ((hi ?? 0) + 0.05) / ((lo ?? 0) + 0.05);
}

const css = readFileSync(
  fileURLToPath(new URL('../../styles/accents.css', import.meta.url)),
  'utf8',
);

function tokens(selector: string): Record<string, number[]> {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const block = css.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`))?.[1];
  if (!block) throw new Error(`No CSS block for ${selector}`);
  const result: Record<string, number[]> = {};
  for (const [, name, values] of block.matchAll(/--([\w-]+):\s*oklch\(([^)]+)\)/g)) {
    result[name!] = values!.trim().split(/\s+/).map(Number);
  }
  return result;
}

describe('accent themes', () => {
  for (const accent of ACCENTS) {
    for (const mode of ['light', 'dark'] as const) {
      it(`${accent} / ${mode}: text on primary meets WCAG AA (4.5:1)`, () => {
        const selector =
          mode === 'light' ? `[data-accent='${accent}']` : `.dark[data-accent='${accent}']`;
        const t = tokens(selector);
        expect(t.primary).toBeDefined();
        expect(t['primary-foreground']).toBeDefined();
        expect(contrast(t.primary!, t['primary-foreground']!)).toBeGreaterThanOrEqual(4.5);
        expect(
          contrast(t['sidebar-primary']!, t['sidebar-primary-foreground']!),
        ).toBeGreaterThanOrEqual(4.5);
      });
    }
  }
});
