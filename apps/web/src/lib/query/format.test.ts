import { describe, expect, it } from 'vitest';
import {
  approxRows,
  cellKind,
  cellPreview,
  cellText,
  formatDuration,
  formatSql,
  prettyJson,
  rowToJson,
  toCsv,
  toJson,
} from './format';

const columns = [
  { name: 'id', type: 'integer' },
  { name: 'note', type: 'text' },
];

describe('cells', () => {
  it('classifies values', () => {
    expect(cellKind(null)).toBe('null');
    expect(cellKind(3)).toBe('number');
    expect(cellKind(false)).toBe('boolean');
    expect(cellKind({ a: 1 })).toBe('json');
    expect(cellKind([1])).toBe('json');
    expect(cellKind('9007199254740993')).toBe('text');
  });

  it('turns values into text', () => {
    expect(cellText(null)).toBe('');
    expect(cellText({ a: [1] })).toBe('{"a":[1]}');
    expect(cellText(true)).toBe('true');
  });

  it('truncates long values on one line', () => {
    expect(cellPreview('a\nb')).toEqual({ text: 'a b', truncated: false });
    const long = cellPreview('x'.repeat(500), 10);
    expect(long).toEqual({ text: `${'x'.repeat(10)}…`, truncated: true });
  });

  it('pretty prints JSON, including JSON held in strings', () => {
    expect(prettyJson({ a: 1 })).toBe('{\n  "a": 1\n}');
    expect(prettyJson('{"a":1}')).toBe('{\n  "a": 1\n}');
    expect(prettyJson('not json')).toBe('not json');
  });
});

describe('toCsv', () => {
  it('writes a header, quotes, commas, newlines and NULL as empty', () => {
    const csv = toCsv(columns, [
      [1, 'plain'],
      [2, 'with, comma'],
      [3, 'say "hi"'],
      [4, 'two\nlines'],
      [5, null],
    ]);
    expect(csv).toBe(
      'id,note\r\n1,plain\r\n2,"with, comma"\r\n3,"say ""hi"""\r\n4,"two\nlines"\r\n5,\r\n',
    );
  });

  it('serializes objects and keeps large integers exact', () => {
    expect(toCsv([{ name: 'v', type: 'jsonb' }], [[{ a: 1 }], ['9007199254740993']])).toBe(
      'v\r\n"{""a"":1}"\r\n9007199254740993\r\n',
    );
  });

  it('defuses spreadsheet formulas but not numbers', () => {
    const csv = toCsv([{ name: 'v', type: 'text' }], [['=1+1'], ['@cmd'], ['-5'], ['+x'], [-5]]);
    expect(csv).toBe("v\r\n'=1+1\r\n'@cmd\r\n-5\r\n'+x\r\n-5\r\n");
  });
});

describe('toJson', () => {
  it('builds objects and suffixes duplicate column names', () => {
    const json = toJson(
      [
        { name: 'a', type: 'integer' },
        { name: 'a', type: 'integer' },
      ],
      [[1, 2]],
    );
    expect(JSON.parse(json)).toEqual([{ a: 1, a_2: 2 }]);
  });

  it('keeps NULL and strings exact', () => {
    expect(JSON.parse(toJson(columns, [[null, '9007199254740993']]))).toEqual([
      { id: null, note: '9007199254740993' },
    ]);
  });

  it('renders one row', () => {
    expect(JSON.parse(`{${rowToJson(columns, [1, 'x']).replace(/^\{|\}$/g, '')}}`)).toEqual({
      id: 1,
      note: 'x',
    });
  });
});

describe('misc formatting', () => {
  it('formats SQL and survives garbage', () => {
    expect(formatSql('select a,b from t where x=1')).toContain('SELECT');
    expect(formatSql('select a,b from t where x=1')).toContain('\n');
    expect(typeof formatSql("select 'unterminated")).toBe('string');
  });

  it('formats durations and approximate counts', () => {
    expect(formatDuration(12)).toBe('12 ms');
    expect(formatDuration(1500)).toBe('1.50 s');
    expect(formatDuration(65_000)).toBe('1 min 5 s');
    expect(approxRows(-1)).toBe('—');
    expect(approxRows(42)).toBe('~42');
    expect(approxRows(2_500_000)).toBe('~2.5M');
  });
});
