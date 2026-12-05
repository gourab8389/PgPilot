import { Readable } from 'node:stream';
import { csvRecords } from './import';
import { jsonLineRecord } from './json-record';
describe('Table import data fidelity', () => {
  it('parses UTF-8, escaped quotes and embedded newlines split across every byte boundary', async () => {
    const text = 'id,text\r\n1,"a ""quote""\nবাংলা"\r\n2,"\\N"\r\n3,\\N\r\n';
    const rows = [];
    for await (const row of csvRecords(
      Readable.from([...Buffer.from(text)].map((byte) => Buffer.from([byte]))),
    ))
      rows.push(row);
    expect(rows.map((row) => [...row])).toEqual([
      ['id', 'text'],
      ['1', 'a "quote"\nবাংলা'],
      ['2', '\\N'],
      ['3', '\\N'],
    ]);
    expect(rows[2]?.quotedFields?.[1]).toBe(true);
    expect(rows[3]?.quotedFields?.[1]).toBe(false);
  });
  it('rejects malformed CSV and over-limit cells', async () => {
    const collect = async (text: string) => {
      for await (const _row of csvRecords(Readable.from([Buffer.from(text)]))) {
        /* consume */
      }
    };
    await expect(collect('id\n"unterminated')).rejects.toThrow('Unterminated');
    await expect(collect('id\n"closed"junk')).rejects.toThrow('Unexpected');
    await expect(collect('id\n' + 'x'.repeat(65537))).rejects.toThrow('64 KiB');
    await expect(collect(Array(201).fill('v').join(','))).rejects.toThrow('Too many CSV columns');
  });
  it('preserves JSONL numeric and nested JSON tokens without precision loss', () => {
    const row = jsonLineRecord(
      '{"amount":12345678901234567890.123456789,"payload":{"n":98765432109876543210},"a":[1,2],"empty":"","missing":null,"flag":true}',
    );
    expect(row).toMatchObject({
      amount: '12345678901234567890.123456789',
      payload: '{"n":98765432109876543210}',
      a: '[1,2]',
      empty: '',
      missing: null,
      flag: 'true',
    });
  });
  it('rejects duplicate keys and handles hostile property names as data', () => {
    expect(() => jsonLineRecord('{"id":1,"id":2}')).toThrow('Duplicate');
    const row = jsonLineRecord('{"__proto__":"literal","constructor":"also literal"}');
    expect(Object.getPrototypeOf(row)).toBe(null);
    expect(row.__proto__).toBe('literal');
  });
});
