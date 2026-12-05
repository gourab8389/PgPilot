import type { TransferCatalogTable } from '@pg-pilot/types';
import { compatible } from './catalog';

const table = (): TransferCatalogTable => ({
  schema: 'public',
  table: 'demo',
  estimatedRows: 0,
  totalBytes: 0,
  columns: [
    {
      name: 'id',
      type: 'integer',
      generated: false,
      identity: true,
      date: false,
      expression: null,
    },
    {
      name: 'value',
      type: 'text',
      generated: false,
      identity: false,
      date: false,
      expression: null,
    },
  ],
  primaryKey: ['id'],
  foreignKeys: [],
  warnings: [],
});

describe('transfer schema compatibility diagnostics', () => {
  it('accepts identical schemas, ignoring estimates and ordinary defaults', async () => {
    const source = table(),
      target = table();
    source.columns[1]!.expression = "'source default'::text";
    target.columns[1]!.expression = "'target default'::text";
    target.estimatedRows = 100;
    target.totalBytes = 8192;
    await expect(compatible([source], [target])).resolves.toBeUndefined();
  });

  it('identifies a missing target table and suggests the two supported remedies', async () => {
    await expect(compatible([table()], [])).rejects.toThrow(
      'Transfer schemas are incompatible for "public"."demo": table is missing from the target.',
    );
    await expect(compatible([table()], [])).rejects.toThrow('choose a new target project');
  });

  it.each([
    [
      'missing column',
      (t: TransferCatalogTable) => {
        t.columns.pop();
      },
      'target column "value" is missing',
    ],
    [
      'extra column',
      (t: TransferCatalogTable) => {
        t.columns.push({ ...t.columns[1]!, name: 'extra' });
      },
      'target has an extra column "extra"',
    ],
    [
      'type',
      (t: TransferCatalogTable) => {
        t.columns[0]!.type = 'bigint';
      },
      'target column "id" has type bigint; expected integer',
    ],
    [
      'order',
      (t: TransferCatalogTable) => {
        t.columns.reverse();
      },
      'column order differs',
    ],
    [
      'identity',
      (t: TransferCatalogTable) => {
        t.columns[0]!.identity = false;
      },
      'identity-column setting differs for "id"',
    ],
    [
      'generated',
      (t: TransferCatalogTable) => {
        t.columns[1]!.generated = true;
      },
      'generated-column setting differs for "value"',
    ],
    [
      'primary key',
      (t: TransferCatalogTable) => {
        t.primaryKey = ['value'];
      },
      'primary-key columns or their order differ',
    ],
    [
      'foreign keys',
      (t: TransferCatalogTable) => {
        t.foreignKeys.push({
          columns: ['id'],
          parentSchema: 'public',
          parentTable: 'parent',
          parentColumns: ['id'],
          deferrable: false,
        });
      },
      'foreign-key relationships differ',
    ],
    [
      'unsafe target',
      (t: TransferCatalogTable) => {
        t.unsupported = true;
      },
      'target has always/replica triggers or rewrite rules',
    ],
  ])('retains rejection for %s with an actionable reason', async (_name, mutate, reason) => {
    const target = table();
    mutate(target);
    await expect(compatible([table()], [target])).rejects.toThrow(reason);
  });

  it('does not expose SQL literals from generated expressions in the error', async () => {
    const source = table(),
      target = table();
    source.columns[1]!.generated = target.columns[1]!.generated = true;
    source.columns[1]!.expression = "'private source literal'::text";
    target.columns[1]!.expression = "'private target literal'::text";
    await expect(compatible([source], [target])).rejects.toThrow(
      'generated expression differs for "value"',
    );
    await expect(compatible([source], [target])).rejects.not.toThrow('private');
  });

  it('identifies unsafe source triggers separately', async () => {
    const source = table();
    source.unsupported = true;
    await expect(compatible([source], [table()])).rejects.toThrow(
      'source has always/replica triggers or rewrite rules',
    );
  });

  it('compares foreign keys independently of catalog order', async () => {
    const source = table(),
      target = table();
    source.foreignKeys = ['first', 'second'].map((parentTable) => ({
      columns: ['id'],
      parentSchema: 'public',
      parentTable,
      parentColumns: ['id'],
      deferrable: false,
    }));
    target.foreignKeys = [...source.foreignKeys].reverse();
    await expect(compatible([source], [target])).resolves.toBeUndefined();
  });
});
