import { describe, expect, it } from 'vitest';
import { tokenize } from './highlight';

describe('tokenize', () => {
  const code = [
    '# .env',
    'DATABASE_URL="postgresql://u:[YOUR-PASSWORD]@h:6543/db?sslmode=require"',
    "import { Pool } from 'pg';",
    'const pool = new Pool({ connectionString: "x" });',
  ].join('\n');

  it('never loses or reorders characters', () => {
    expect(
      tokenize(code)
        .map((t) => t.text)
        .join(''),
    ).toBe(code);
  });

  it('marks comments, strings, keywords and the password placeholder', () => {
    const tokens = tokenize(code);
    expect(tokens[0]).toEqual({ kind: 'comment', text: '# .env' });
    expect(tokens.some((t) => t.kind === 'placeholder' && t.text === '[YOUR-PASSWORD]')).toBe(true);
    expect(tokens.some((t) => t.kind === 'keyword' && t.text === 'DATABASE_URL')).toBe(true);
    expect(tokens.some((t) => t.kind === 'keyword' && t.text === 'import')).toBe(true);
    expect(tokens.some((t) => t.kind === 'string' && t.text.startsWith('"postgresql'))).toBe(true);
  });
});
