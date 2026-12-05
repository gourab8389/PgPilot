import { enableRlsStatement } from './dataapi.service';

describe('enableRlsStatement', () => {
  it('is exactly one ALTER TABLE with quoted identifiers', () => {
    expect(enableRlsStatement('public', 'notes')).toBe('ALTER TABLE "public"."notes" ENABLE ROW LEVEL SECURITY');
    expect(enableRlsStatement('tenant_1', 'Order Items')).toBe(
      'ALTER TABLE "tenant_1"."Order Items" ENABLE ROW LEVEL SECURITY',
    );
  });

  it('keeps a quote, a semicolon or a comment inside the identifier', () => {
    const sql = enableRlsStatement('public', 'x"; DROP TABLE y; --');
    expect(sql).toBe('ALTER TABLE "public"."x""; DROP TABLE y; --" ENABLE ROW LEVEL SECURITY');
    // Everything between the identifier quotes is one name: removing the escaped quotes leaves no statement break.
    const afterTable = sql.slice('ALTER TABLE "public".'.length);
    const name = afterTable.slice(1, afterTable.lastIndexOf('"'));
    expect(name.replace(/""/g, '')).not.toContain('"');
  });

  it('quotes a schema name the same way', () => {
    expect(enableRlsStatement('we"ird', 't')).toBe('ALTER TABLE "we""ird"."t" ENABLE ROW LEVEL SECURITY');
  });
});
