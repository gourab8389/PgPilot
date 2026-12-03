/** Dependency-free boundary validation, shared by the API and agent. Never includes input values in errors. */
type Rule = (value: unknown) => boolean;
const string =
  (max = 63): Rule =>
  (value) =>
    typeof value === 'string' &&
    value.length > 0 &&
    !value.includes('\0') &&
    new TextEncoder().encode(value).length <= max;
const text: Rule = (value) =>
  value === null ||
  (typeof value === 'string' &&
    new TextEncoder().encode(value).length <= 65536 &&
    !value.includes('\0'));
const bool: Rule = (value) => typeof value === 'boolean';
const queryId: Rule = optionalQueryId;
function optionalQueryId(value: unknown): boolean {
  return value === undefined || (typeof value === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(value));
}
const integer =
  (min: number, max: number): Rule =>
  (value) =>
    Number.isSafeInteger(value) && Number(value) >= min && Number(value) <= max;
const optional =
  (rule: Rule): Rule =>
  (value) =>
    value === undefined || rule(value);
const one =
  (...values: string[]): Rule =>
  (value) =>
    typeof value === 'string' && values.includes(value);
const array =
  (rule: Rule, max: number, min = 0): Rule =>
  (value) =>
    Array.isArray(value) && value.length >= min && value.length <= max && value.every(rule);
const object =
  (fields: Record<string, Rule>): Rule =>
  (value) =>
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).every((key) => Object.hasOwn(fields, key)) &&
    Object.entries(fields).every(([key, rule]) => rule((value as Record<string, unknown>)[key]));
const record =
  (rule: Rule, max = 200): Rule =>
  (value) =>
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).length <= max &&
    Object.entries(value).every(([key, entry]) => string()(key) && rule(entry));
const defaultValue = object({ default: (value) => value === true });
const defaults = (value: unknown) =>
  object({ kind: one('none', 'now', 'uuid') })(value) ||
  object({ kind: one('literal'), value: (value) => typeof value === 'string' && text(value) })(
    value,
  );
const definition = object({
  name: string(),
  type: string(128),
  nullable: optional(bool),
  default: optional(defaults),
  identity: optional(bool),
});
const filter = object({
  column: string(),
  operator: one(
    'eq',
    'neq',
    'gt',
    'gte',
    'lt',
    'lte',
    'like',
    'ilike',
    'in',
    'is null',
    'is not null',
  ),
  value: optional(text),
  values: optional(array((value) => typeof value === 'string' && text(value), 500)),
});
const page = {
  queryId,
  schema: string(),
  table: string(),
  limit: optional(integer(1, 500)),
  columns: optional(array(string(), 200, 1)),
  filters: optional(array(filter, 50)),
  sort: optional(object({ column: string(), direction: one('asc', 'desc') })),
  cursor: optional(record(text, 33)),
  exactCount: optional(bool),
};
const structureOperation = object({
  kind: one(
    'createTable',
    'renameTable',
    'dropTable',
    'addColumn',
    'alterColumn',
    'renameColumn',
    'dropColumn',
    'addPrimaryKey',
    'addForeignKey',
    'addUnique',
    'createIndex',
    'dropIndex',
    'rebuildIndex',
    'dropConstraint',
    'enableRLS',
  ),
  schema: string(),
  table: string(),
  name: optional(string()),
  column: optional(string()),
  definition: optional(definition),
  columns: optional(array(string(), 32, 1)),
  reference: optional(
    object({ schema: string(), table: string(), columns: array(string(), 32, 1) }),
  ),
  method: optional(one('btree', 'hash', 'gin')),
  unique: optional(bool),
  concurrently: optional(bool),
  nullable: optional(bool),
  default: optional(defaults),
  type: optional(string(128)),
  enabled: optional(bool),
});
const rules: Record<string, Rule> = {
  catalog: object({}),
  bootstrap: object({}),
  graph: object({}),
  page: object(page),
  apply: object({
    queryId,
    schema: string(),
    table: string(),
    operations: array(
      object({
        kind: one('insert', 'update', 'delete'),
        values: optional(record((value) => text(value) || defaultValue(value))),
        key: optional(record(text, 32)),
        version: optional(string(64)),
        overwrite: optional(bool),
      }),
      5000,
      1,
    ),
  }),
  lookup: object({
    schema: string(),
    table: string(),
    column: string(),
    search: (value) => typeof value === 'string' && value.length <= 200,
    labelColumn: optional(string()),
  }),
  'structure/preview': object({
    queryId,
    operations: array(structureOperation, 100, 1),
    previewHash: optional(string(64)),
    confirmations: optional(array(string(), 100)),
  }),
  export: object({ ...page, format: one('csv', 'jsonl'), wholeTable: optional(bool) }),
  import: object({
    queryId,
    schema: string(),
    table: string(),
    format: one('csv', 'jsonl'),
    mapping: record(string()),
    conflict: one('insert', 'skip', 'upsert'),
    emptyAsNull: optional(bool),
    nullMarker: optional((value) => typeof value === 'string' && value.length <= 100),
    bytes: integer(1, 128 * 1024 ** 2),
  }),
};
rules['structure/apply'] = rules['structure/preview']!;
export function validateEditorInput(action: string, input: unknown): void {
  if (!rules[action]?.(input)) throw new TypeError('Invalid table editor request');
}
