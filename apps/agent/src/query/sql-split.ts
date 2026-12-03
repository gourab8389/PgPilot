export interface SqlStatement {
  text: string;
  /** UTF-16 offset of `text` in the original SQL. */
  offset: number;
}

/**
 * Splits SQL at top-level semicolons so each statement can run (and fail) on its own.
 *
 * This is only for reporting: results per statement and the position of an error. It is never
 * a security control. Every statement is sent with the extended protocol, which Postgres
 * rejects if it still holds more than one command, so a split that is wrong cannot sneak
 * extra commands past the read-only transaction.
 */
export function splitSql(sql: string): SqlStatement[] {
  const statements: SqlStatement[] = [];
  let start = 0;
  let significant = false;
  let i = 0;
  const n = sql.length;

  const flush = (end: number) => {
    if (significant) statements.push({ text: sql.slice(start, end), offset: start });
    significant = false;
  };

  while (i < n) {
    const c = sql[i]!;
    const next = sql[i + 1];
    if (c === '-' && next === '-') {
      const end = sql.indexOf('\n', i);
      i = end === -1 ? n : end + 1;
    } else if (c === '/' && next === '*') {
      let depth = 1;
      i += 2;
      while (i < n && depth > 0) {
        if (sql[i] === '/' && sql[i + 1] === '*') {
          depth++;
          i += 2;
        } else if (sql[i] === '*' && sql[i + 1] === '/') {
          depth--;
          i += 2;
        } else i++;
      }
    } else if (c === "'" || c === '"') {
      significant = true;
      // E'...' strings also treat backslash as an escape.
      const escapes =
        c === "'" && /[eE]/.test(sql[i - 1] ?? '') && !/[A-Za-z0-9_]/.test(sql[i - 2] ?? '');
      i++;
      while (i < n) {
        if (escapes && sql[i] === '\\') i += 2;
        else if (sql[i] === c && sql[i + 1] === c) i += 2;
        else if (sql[i] === c) break;
        else i++;
      }
      i++;
    } else if (c === '$') {
      const tag = /^\$[A-Za-z_\u0080-￿]?[A-Za-z0-9_\u0080-￿]*\$/.exec(sql.slice(i, i + 100));
      const previous = sql[i - 1] ?? '';
      if (tag && !/[A-Za-z0-9_$]/.test(previous)) {
        significant = true;
        const end = sql.indexOf(tag[0], i + tag[0].length);
        i = end === -1 ? n : end + tag[0].length;
      } else {
        significant = true;
        i++;
      }
    } else if (c === ';') {
      flush(i);
      i++;
      start = i;
    } else {
      if (!/\s/.test(c)) significant = true;
      i++;
    }
  }
  flush(n);
  return statements;
}

/**
 * Postgres counts error positions in characters (code points, 1-based) of the statement it
 * received. Converts that to a 1-based offset in the original SQL, in UTF-16 units like
 * editors use.
 */
export function absolutePosition(
  sql: string,
  statement: SqlStatement,
  position: number | null,
): number | null {
  if (position === null || !Number.isFinite(position) || position < 1) return null;
  let units = 0;
  let points = 0;
  for (const char of statement.text) {
    if (points === position - 1) break;
    units += char.length;
    points++;
  }
  return Math.min(statement.offset + units + 1, sql.length + 1);
}
