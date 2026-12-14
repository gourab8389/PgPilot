import { describe, expect, it } from 'vitest';
import type { SchemaCatalog } from '@pg-pilot/types';
import { buildCompletions, parseAliases } from './completions';

const catalog: SchemaCatalog = {
  schemas: [
    { name: 'public', owner: 'me' },
    { name: 'shop', owner: 'me' },
  ],
  tables: [
    {
      schema: 'public',
      name: 'users',
      approxRows: 2,
      primaryKey: ['id'],
      foreignKeys: [],
      indexes: [],
      columns: [
        {
          name: 'id',
          type: 'integer',
          nullable: false,
          default: null,
          position: 1,
          isPrimaryKey: true,
        },
        {
          name: 'Full Name',
          type: 'text',
          nullable: true,
          default: null,
          position: 2,
          isPrimaryKey: false,
        },
      ],
    },
  ],
  views: [],
  functions: [
    {
      schema: 'public',
      name: 'double_it',
      args: 'x integer',
      returnType: 'integer',
      kind: 'function',
    },
  ],
  enums: [],
  extensions: [],
};

describe('completions', () => {
  it('offers keywords, schemas, tables, functions and columns', () => {
    const labels = buildCompletions(catalog, 'select ').map((e) => e.label);
    expect(labels).toEqual(
      expect.arrayContaining(['SELECT', 'public', 'users', 'public.users', 'double_it', 'id']),
    );
  });

  it('after "table." offers only that table’s columns, quoting odd names', () => {
    const entries = buildCompletions(catalog, 'select users.');
    expect(entries.map((e) => e.insertText)).toEqual(['id', '"Full Name"']);
  });

  it('resolves aliases', () => {
    const sql = 'select * from users u join public.users as v on 1=1';
    expect(parseAliases(sql).get('u')).toBe('users');
    expect(parseAliases(sql).get('v')).toBe('users');
    expect(buildCompletions(catalog, 'select * from users u where u.').map((e) => e.label)).toEqual(
      ['id', 'Full Name'],
    );
  });

  it('does not take keywords for aliases', () => {
    expect(parseAliases('select * from users where id = 1').has('where')).toBe(false);
  });

  it('works before the schema has loaded', () => {
    expect(buildCompletions(undefined, 'sel').length).toBeGreaterThan(10);
    expect(buildCompletions(undefined, 'users.')).toEqual([]);
  });

  it('lists tables of a schema after "schema."', () => {
    expect(buildCompletions(catalog, 'select * from public.').map((e) => e.label)).toEqual([
      'users',
    ]);
  });
});
