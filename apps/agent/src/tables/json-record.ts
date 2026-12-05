import { AgentError } from '../common/agent-error';

/** Read top-level JSON tokens without converting numeric or nested JSON cells through JS numbers. */
export function jsonLineRecord(line: string): Record<string, string | null> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    throw AgentError.badRequest('Invalid JSON Lines record');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
    throw AgentError.badRequest('Each JSON Lines record must be an object');
  const result: Record<string, string | null> = Object.create(null) as Record<
    string,
    string | null
  >;
  let position = line.indexOf('{') + 1;
  const whitespace = () => {
    while (/\s/.test(line[position] ?? 'x')) position++;
  };
  const quoted = () => {
    position++;
    while (position < line.length) {
      const character = line[position++]!;
      if (character === '\\') position++;
      else if (character === '"') break;
    }
  };
  for (;;) {
    whitespace();
    if (line[position] === '}') break;
    const keyStart = position;
    quoted();
    const key = JSON.parse(line.slice(keyStart, position)) as string;
    whitespace();
    position++;
    whitespace();
    const start = position;
    if (line[position] === '"') quoted();
    else {
      let depth = 0;
      while (position < line.length) {
        const character = line[position]!;
        if (character === '"') {
          quoted();
          continue;
        }
        if (depth === 0 && (character === ',' || character === '}')) break;
        if (character === '{' || character === '[') depth++;
        if (character === '}' || character === ']') depth--;
        position++;
      }
    }
    const token = line.slice(start, position).trim();
    if (Object.hasOwn(result, key)) throw AgentError.badRequest('Duplicate JSON Lines column');
    result[key] =
      token === 'null' ? null : token.startsWith('"') ? (JSON.parse(token) as string) : token;
    whitespace();
    if (line[position] === '}') break;
    position++;
  }
  return result;
}
