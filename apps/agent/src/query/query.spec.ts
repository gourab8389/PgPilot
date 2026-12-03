import { AgentError } from '../common/agent-error';
import { BUILTIN_TYPES, capBytea, convertValue } from './convert';
import { QueryLimiter } from './query-limiter';
import { absolutePosition, splitSql } from './sql-split';

const lookup = (oid: number) => BUILTIN_TYPES.get(oid);

describe('splitSql', () => {
  it('splits at top-level semicolons and skips empty statements', () => {
    expect(splitSql('select 1;; select 2 ;  \n').map((s) => s.text.trim())).toEqual([
      'select 1',
      'select 2',
    ]);
  });

  it('ignores semicolons in strings, identifiers, comments and dollar quotes', () => {
    const sql = `select 'a;b', "c;d"; -- x;y\n/* p;q /* nested; */ ; */ select $$e;f$$, $t$g;h$t$; select E'\\';' `;
    expect(splitSql(sql)).toHaveLength(3);
  });

  it('keeps comment-only input as no statements', () => {
    expect(splitSql('-- nothing\n/* here */')).toEqual([]);
  });

  it('records offsets and maps Postgres positions to the whole text', () => {
    const sql = 'select 1;\nselect bad';
    const [, second] = splitSql(sql);
    expect(second?.offset).toBe(9);
    // Position 9 (1-based) in "\nselect bad" is the "b" of bad.
    expect(sql[absolutePosition(sql, second!, 9)! - 1]).toBe('b');
    expect(absolutePosition(sql, second!, null)).toBeNull();
  });

  it('counts astral characters as one in Postgres positions', () => {
    const sql = "select '😀', bad";
    const [only] = splitSql(sql);
    const postgresPosition = [...sql].indexOf('b') + 1;
    expect(sql[absolutePosition(sql, only!, postgresPosition)! - 1]).toBe('b');
  });
});

describe('convertValue', () => {
  it('keeps bigint and numeric exact as strings, numbers for small ints', () => {
    expect(convertValue('9007199254740993', 20, lookup)).toBe('9007199254740993');
    expect(convertValue('1.10', 1700, lookup)).toBe('1.10');
    expect(convertValue('42', 23, lookup)).toBe(42);
    expect(convertValue('NaN', 701, lookup)).toBe('NaN');
    expect(convertValue('t', 16, lookup)).toBe(true);
    expect(convertValue(null, 23, lookup)).toBeNull();
  });

  it('parses json and falls back to text', () => {
    expect(convertValue('{"a":1}', 3802, lookup)).toEqual({ a: 1 });
    expect(convertValue('{broken', 114, lookup)).toBe('{broken');
  });

  it('parses arrays, nested arrays, quotes and nulls', () => {
    expect(convertValue('{1,2,NULL}', 1007, lookup)).toEqual([1, 2, null]);
    expect(convertValue('{{1,2},{3,4}}', 1007, lookup)).toEqual([
      [1, 2],
      [3, 4],
    ]);
    expect(convertValue('{"a b","c\\"d",NULL}', 1009, lookup)).toEqual(['a b', 'c"d', null]);
    expect(convertValue('{9007199254740993}', 1016, lookup)).toEqual(['9007199254740993']);
    expect(convertValue('{}', 1007, lookup)).toEqual([]);
  });

  it('caps large bytea values', () => {
    expect(capBytea('\\xdead')).toBe('\\xdead');
    const big = `\\x${'ab'.repeat(10_000)}`;
    expect(capBytea(big)).toContain('(10000 bytes, showing 4096)');
    expect(capBytea(big).length).toBeLessThan(big.length);
  });
});

describe('QueryLimiter', () => {
  const never = () => new Promise<never>(() => undefined);

  it('rejects with 429 beyond the per-project and global caps and frees slots', async () => {
    const limiter = new QueryLimiter(2, 3);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const held = [limiter.run('a', () => gate), limiter.run('a', () => gate)];
    await expect(limiter.run('a', never)).rejects.toMatchObject({ status: 429 });
    const other = limiter.run('b', () => gate);
    const global = await limiter.run('c', never).catch((error: unknown) => error);
    expect(global).toBeInstanceOf(AgentError);
    expect((global as AgentError).status).toBe(429);
    release();
    await Promise.all([...held, other]);
    expect(limiter.running).toBe(0);
    await expect(limiter.run('a', async () => 'ok')).resolves.toBe('ok');
  });

  it('gives the slot back when the work fails', async () => {
    const limiter = new QueryLimiter(1, 1);
    await expect(
      limiter.run('a', async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    await expect(limiter.run('a', async () => 1)).resolves.toBe(1);
  });
});
