'use client';
import { useState } from 'react';
import type {
  EditorDefault,
  EditorGraph,
  EditorStructureOperation,
  EditorStructurePlan,
  EditorTable,
} from '@pg-pilot/types';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import { describeError } from '@/lib/api/describe-error';
import { tableApi } from '@/lib/tables/api';
import { selectClass } from './model';

const kinds: EditorStructureOperation['kind'][] = [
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
  'dropConstraint',
  'enableRLS',
];
const labels: Record<EditorStructureOperation['kind'], string> = {
  createTable: 'Create table',
  renameTable: 'Rename table',
  dropTable: 'Drop table',
  addColumn: 'Add column',
  alterColumn: 'Alter column',
  renameColumn: 'Rename column',
  dropColumn: 'Drop column',
  addPrimaryKey: 'Add primary key',
  addForeignKey: 'Add foreign key',
  addUnique: 'Add unique constraint',
  createIndex: 'Create index',
  dropIndex: 'Drop index',
  rebuildIndex: 'Drop and recreate invalid index',
  dropConstraint: 'Drop constraint',
  enableRLS: 'Change row-level security',
};
export function StructureDialog({
  org,
  project,
  table,
  graph,
  initial,
  presetName,
  onClose,
  onApplied,
}: {
  org: string;
  project: string;
  table: EditorTable | null;
  graph: EditorGraph | undefined;
  initial: EditorStructureOperation['kind'];
  presetName?: string;
  onClose: () => void;
  onApplied: (table?: string) => void;
}) {
  const [kind, setKind] = useState(initial),
    [name, setName] = useState(
      presetName ??
        (initial === 'createTable'
          ? ''
          : initial === 'addPrimaryKey'
            ? `${table?.name ?? 'table'}_pkey`
            : ''),
    ),
    [columnName, setColumnName] = useState(table?.columns[0]?.name ?? ''),
    [type, setType] = useState(initial === 'createTable' ? 'bigint' : 'text'),
    [nullable, setNullable] = useState('unchanged'),
    [identity, setIdentity] = useState(initial === 'createTable'),
    [autoPK, setAutoPK] = useState(true),
    [defaultKind, setDefaultKind] = useState('unchanged'),
    [literal, setLiteral] = useState(''),
    [columns, setColumns] = useState<string[]>([]),
    [reference, setReference] = useState(''),
    [references, setReferences] = useState<string[]>([]),
    [method, setMethod] = useState<'btree' | 'hash' | 'gin'>('btree'),
    [unique, setUnique] = useState(false),
    [concurrently, setConcurrently] = useState(false),
    [rls, setRls] = useState(true),
    [plan, setPlan] = useState<EditorStructurePlan | null>(null),
    [confirmations, setConfirmations] = useState<Record<string, string>>({}),
    [busy, setBusy] = useState(false),
    [queryId, setQueryId] = useState<string | null>(null),
    [error, setError] = useState<string | null>(null);
  const selectedReference = graph?.tables.find(
    (item) => `${item.schema}.${item.name}` === reference,
  );
  const defaultValue: EditorDefault | undefined =
    defaultKind === 'unchanged'
      ? undefined
      : defaultKind === 'literal'
        ? { kind: 'literal', value: literal }
        : { kind: defaultKind as 'now' | 'uuid' | 'none' };
  const makeOperations = (): EditorStructureOperation[] => {
    const common = {
      kind,
      schema: table?.schema ?? 'public',
      table: kind === 'createTable' ? name : table!.name,
    };
    if (kind === 'createTable')
      return [
        {
          ...common,
          definition: {
            name: 'id',
            type,
            identity,
            nullable: false,
            ...(defaultValue ? { default: defaultValue } : {}),
          },
        },
        ...(autoPK
          ? [
              {
                kind: 'addPrimaryKey' as const,
                schema: common.schema,
                table: name,
                name: `${name.slice(0, 57)}_pkey`,
                columns: ['id'],
              },
            ]
          : []),
      ];
    if (kind === 'addColumn')
      return [
        {
          ...common,
          definition: {
            name,
            type,
            nullable: nullable !== 'required',
            identity,
            ...(defaultValue ? { default: defaultValue } : {}),
          },
        },
      ];
    if (kind === 'alterColumn')
      return [
        {
          ...common,
          column: columnName,
          ...(type ? { type } : {}),
          ...(nullable !== 'unchanged' ? { nullable: nullable === 'nullable' } : {}),
          ...(defaultValue ? { default: defaultValue } : {}),
        },
      ];
    if (kind === 'renameColumn') return [{ ...common, column: columnName, name }];
    if (kind === 'dropColumn') return [{ ...common, column: columnName }];
    if (kind === 'renameTable') return [{ ...common, name }];
    if (['addPrimaryKey', 'addUnique', 'createIndex', 'addForeignKey'].includes(kind))
      return [
        {
          ...common,
          name,
          columns,
          ...(kind === 'createIndex' ? { method, unique, concurrently } : {}),
          ...(kind === 'addForeignKey' && selectedReference
            ? {
                reference: {
                  schema: selectedReference.schema,
                  table: selectedReference.name,
                  columns: references,
                },
              }
            : {}),
        },
      ];
    if (kind === 'dropIndex' || kind === 'rebuildIndex' || kind === 'dropConstraint')
      return [{ ...common, name }];
    if (kind === 'enableRLS') return [{ ...common, enabled: rls }];
    return [common];
  };
  const run = async (apply: boolean) => {
    setBusy(true);
    setError(null);
    const id = crypto.randomUUID();
    setQueryId(id);
    try {
      const operations = makeOperations();
      if (apply) {
        await tableApi.structure(org, project, {
          queryId: id,
          operations,
          previewHash: plan!.hash,
          confirmations: Object.values(confirmations),
        });
        toast.success('Schema changes applied');
        onApplied(kind === 'createTable' ? name : kind === 'renameTable' ? name : undefined);
        onClose();
      } else {
        const preview = await tableApi.preview(org, project, { queryId: id, operations });
        setPlan(preview);
        setConfirmations({});
      }
    } catch (issue) {
      setError(describeError(issue));
    } finally {
      setBusy(false);
      setQueryId(null);
    }
  };
  const defaultsField = (
    <div className="grid gap-2">
      <label htmlFor="ddl-default" className="text-sm">
        Default
      </label>
      <select
        id="ddl-default"
        className={selectClass}
        value={defaultKind}
        onChange={(event) => setDefaultKind(event.target.value)}
      >
        <option value="unchanged">Keep current / no new default</option>
        <option value="none">Remove default</option>
        <option value="literal">Literal value</option>
        <option value="now">Current timestamp</option>
        <option value="uuid">Generate UUID</option>
      </select>
      {defaultKind === 'literal' && (
        <Input
          aria-label="Default literal value"
          value={literal}
          onChange={(event) => setLiteral(event.target.value)}
        />
      )}
    </div>
  );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent className="max-h-[90dvh] overflow-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{labels[kind]}</DialogTitle>
          <DialogDescription>
            {table
              ? `${table.schema}.${table.name}`
              : 'Create a table with an id column, then add other columns.'}{' '}
            Preview the SQL before applying.
          </DialogDescription>
        </DialogHeader>
        {!plan ? (
          <form
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              void run(false);
            }}
          >
            {table && kind !== 'rebuildIndex' && (
              <label className="grid gap-2 text-sm">
                Operation
                <select
                  aria-label="Schema operation"
                  className={selectClass}
                  value={kind}
                  onChange={(event) => {
                    setKind(event.target.value as typeof kind);
                    setName('');
                  }}
                >
                  {kinds
                    .filter((item) => item !== 'createTable')
                    .map((item) => (
                      <option key={item} value={item}>
                        {labels[item]}
                      </option>
                    ))}
                </select>
              </label>
            )}
            {[
              'createTable',
              'renameTable',
              'addColumn',
              'renameColumn',
              'addPrimaryKey',
              'addForeignKey',
              'addUnique',
              'createIndex',
            ].includes(kind) && (
              <label className="grid gap-2 text-sm">
                {kind === 'createTable'
                  ? 'Table name'
                  : kind === 'addColumn'
                    ? 'Column name'
                    : 'New name'}
                <Input
                  required
                  aria-label={
                    kind === 'createTable'
                      ? 'Table name'
                      : kind === 'addColumn'
                        ? 'Column name'
                        : 'New name'
                  }
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="lowercase_name"
                  maxLength={63}
                />
              </label>
            )}
            {['alterColumn', 'renameColumn', 'dropColumn'].includes(kind) && (
              <label className="grid gap-2 text-sm">
                Column
                <select
                  aria-label="Column"
                  className={selectClass}
                  value={columnName}
                  onChange={(event) => {
                    setColumnName(event.target.value);
                    setType(
                      table?.columns.find((item) => item.name === event.target.value)?.type ??
                        'text',
                    );
                  }}
                >
                  {table?.columns.map((field) => (
                    <option key={field.name} value={field.name}>
                      {field.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {['createTable', 'addColumn', 'alterColumn'].includes(kind) && (
              <>
                <label className="grid gap-2 text-sm">
                  {kind === 'createTable' ? 'ID type' : 'Column type'}
                  <input
                    aria-label="Column type"
                    className={selectClass}
                    list="table-column-types"
                    value={type}
                    onChange={(event) => setType(event.target.value)}
                    required
                  />
                  <datalist id="table-column-types">
                    {[
                      'text',
                      'integer',
                      'bigint',
                      'numeric',
                      'numeric(20,6)',
                      'boolean',
                      'date',
                      'timestamptz',
                      'jsonb',
                      'uuid',
                      'text[]',
                      'bytea',
                      ...(graph?.enums.map((item) => `${item.schema}.${item.name}`) ?? []),
                    ].map((option) => (
                      <option key={option} value={option} />
                    ))}
                  </datalist>
                </label>
                {kind !== 'createTable' && (
                  <label className="grid gap-2 text-sm">
                    Nullability
                    <select
                      aria-label="Nullability"
                      className={selectClass}
                      value={nullable}
                      onChange={(event) => setNullable(event.target.value)}
                    >
                      <option value="unchanged">Keep current / nullable new column</option>
                      <option value="nullable">Allow NULL</option>
                      <option value="required">Require a value (NOT NULL)</option>
                    </select>
                  </label>
                )}
                {kind !== 'alterColumn' && (
                  <label className="flex gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={identity}
                      onChange={(event) => setIdentity(event.target.checked)}
                    />
                    Generate identity values (integer types)
                  </label>
                )}
                {kind === 'createTable' && (
                  <label className="flex gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={autoPK}
                      onChange={(event) => setAutoPK(event.target.checked)}
                    />
                    Make id the primary key
                  </label>
                )}
                {defaultsField}
              </>
            )}
            {['addPrimaryKey', 'addUnique', 'createIndex', 'addForeignKey'].includes(kind) && (
              <fieldset className="grid gap-2 rounded border p-3">
                <legend className="px-1 text-sm">Columns (selection order is preserved)</legend>
                {table?.columns.map((field) => (
                  <label key={field.name} className="flex gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={columns.includes(field.name)}
                      onChange={(event) =>
                        setColumns(
                          event.target.checked
                            ? [...columns, field.name]
                            : columns.filter((name) => name !== field.name),
                        )
                      }
                    />
                    {field.name}
                  </label>
                ))}
              </fieldset>
            )}
            {kind === 'addForeignKey' && (
              <>
                <label className="grid gap-2 text-sm">
                  Referenced table
                  <select
                    aria-label="Referenced table"
                    className={selectClass}
                    value={reference}
                    onChange={(event) => {
                      setReference(event.target.value);
                      setReferences([]);
                    }}
                  >
                    <option value="">Choose a table</option>
                    {graph?.tables.map((item) => (
                      <option
                        key={`${item.schema}.${item.name}`}
                        value={`${item.schema}.${item.name}`}
                      >
                        {item.schema}.{item.name}
                      </option>
                    ))}
                  </select>
                </label>
                <fieldset className="grid gap-2 rounded border p-3">
                  <legend className="px-1 text-sm">Referenced columns (matching order)</legend>
                  {selectedReference?.columns.map((field) => (
                    <label key={field.name} className="flex gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={references.includes(field.name)}
                        onChange={(event) =>
                          setReferences(
                            event.target.checked
                              ? [...references, field.name]
                              : references.filter((name) => name !== field.name),
                          )
                        }
                      />
                      {field.name}
                    </label>
                  ))}
                </fieldset>
              </>
            )}
            {kind === 'createIndex' && (
              <>
                <label className="grid gap-2 text-sm">
                  Index method
                  <select
                    aria-label="Index method"
                    className={selectClass}
                    value={method}
                    onChange={(event) => setMethod(event.target.value as typeof method)}
                  >
                    {['btree', 'hash', 'gin'].map((option) => (
                      <option key={option}>{option}</option>
                    ))}
                  </select>
                </label>
                <label className="flex gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={unique}
                    disabled={method !== 'btree'}
                    onChange={(event) => setUnique(event.target.checked)}
                  />
                  Unique index
                </label>
                <label className="flex gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={concurrently}
                    onChange={(event) => setConcurrently(event.target.checked)}
                  />
                  Build concurrently (runs outside a transaction)
                </label>
              </>
            )}
            {kind === 'rebuildIndex' && (
              <p role="status" className="text-sm">
                Invalid index: {name}. A cancelled concurrent build can leave an index that
                PostgreSQL cannot use. Preview dropping and rebuilding it; this takes a table lock.
              </p>
            )}
            {(kind === 'dropIndex' || kind === 'dropConstraint') && (
              <label className="grid gap-2 text-sm">
                {kind === 'dropIndex' ? 'Index' : 'Constraint'}
                <select
                  required
                  className={selectClass}
                  aria-label="Object to remove"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                >
                  <option value="">Choose an object</option>
                  {(kind === 'dropIndex' ? graph?.indexes : graph?.constraints)
                    ?.filter((item) => item.schema === table?.schema && item.table === table.name)
                    .map((item) => (
                      <option key={item.name}>{item.name}</option>
                    ))}
                </select>
              </label>
            )}
            {kind === 'enableRLS' && (
              <label className="flex gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={rls}
                  onChange={(event) => setRls(event.target.checked)}
                />
                Enable row-level security
              </label>
            )}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" disabled={busy}>
                {busy ? 'Preparing…' : 'Preview SQL'}
              </Button>
            </div>
          </form>
        ) : (
          <div className="grid gap-4">
            <pre className="bg-muted max-h-64 overflow-auto rounded p-4 text-xs">
              {plan.sql.join(';\n')};
            </pre>
            <ul className="list-disc space-y-1 pl-5 text-sm">
              {plan.warnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
            {plan.confirmations.map((name) => (
              <label className="grid gap-2 text-sm" key={name}>
                Type {name} to confirm its removal
                <Input
                  aria-label={`Confirm ${name}`}
                  value={confirmations[name] ?? ''}
                  onChange={(event) =>
                    setConfirmations({ ...confirmations, [name]: event.target.value })
                  }
                />
              </label>
            ))}
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="outline" disabled={busy} onClick={() => setPlan(null)}>
                Back
              </Button>
              <Button
                disabled={busy || plan.confirmations.some((name) => confirmations[name] !== name)}
                onClick={() => void run(true)}
              >
                {busy ? 'Applying…' : 'Apply schema changes'}
              </Button>
            </div>
          </div>
        )}
        {busy && queryId && (
          <Button
            variant="outline"
            onClick={() =>
              void tableApi
                .cancel(org, project, queryId)
                .then(() => toast.info('Cancellation requested'))
                .catch((issue) => setError(describeError(issue)))
            }
          >
            Cancel running operation
          </Button>
        )}
        {error && (
          <p role="alert" className="text-destructive text-sm">
            {error}
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}
