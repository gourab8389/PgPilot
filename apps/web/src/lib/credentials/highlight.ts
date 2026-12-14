/** Tiny dependency-free tokenizer for the connection snippets (shell, env, JS/TS, Python, JDBC). */

export type TokenKind = 'comment' | 'string' | 'keyword' | 'placeholder' | 'plain';
export interface Token {
  kind: TokenKind;
  text: string;
}

const KEYWORDS = new Set([
  'import',
  'from',
  'const',
  'export',
  'new',
  'await',
  'type',
  'psql',
  'DATABASE_URL',
  'DIRECT_URL',
  'create_engine',
  'async',
  'await',
]);
const PLACEHOLDER = '[YOUR-PASSWORD]';

// Order matters: comments first, then strings, then words.
const PATTERN = /(#[^\n]*)|("(?:[^"\\n]|\.)*")|([A-Za-z_][A-Za-z0-9_]*)|(\s+)|(.)/g;

function splitPlaceholder(text: string, kind: TokenKind): Token[] {
  if (!text.includes(PLACEHOLDER)) return [{ kind, text }];
  return text
    .split(PLACEHOLDER)
    .flatMap((part, index): Token[] => [
      ...(index > 0 ? [{ kind: 'placeholder' as const, text: PLACEHOLDER }] : []),
      ...(part ? [{ kind, text: part }] : []),
    ]);
}

/** Splits code into tokens; concatenating every token's text gives the original code back. */
export function tokenize(code: string): Token[] {
  const tokens: Token[] = [];
  const push = (token: Token) => {
    const last = tokens[tokens.length - 1];
    if (last && last.kind === token.kind && token.kind === 'plain') last.text += token.text;
    else tokens.push(token);
  };
  for (const match of code.matchAll(PATTERN)) {
    const [text, comment, string, word] = match;
    if (comment) splitPlaceholder(text, 'comment').forEach(push);
    else if (string) splitPlaceholder(text, 'string').forEach(push);
    else if (word && KEYWORDS.has(word)) push({ kind: 'keyword', text });
    else splitPlaceholder(text, 'plain').forEach(push);
  }
  return tokens;
}
