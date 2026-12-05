import type { EditorGraph } from '@pg-pilot/types';
import type { ManagedQueryContext } from '../query/query-runner';
import { catalog } from './catalog';

export async function graph(context: ManagedQueryContext): Promise<EditorGraph> {
  const tables = await catalog(context);
  const visible = `n.nspname NOT LIKE 'pg\\_%' ESCAPE '\\' AND n.nspname NOT IN ('information_schema','spernix_transfer','spernix_quota')`;
  const indexes = await context.read(
    `SELECT n.nspname,t.relname,c.relname,pg_get_indexdef(i.indexrelid),i.indisprimary::text,i.indisunique::text,i.indisvalid::text FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid JOIN pg_class t ON t.oid=i.indrelid JOIN pg_namespace n ON n.oid=t.relnamespace WHERE ${visible} ORDER BY 1,2,3 LIMIT 5000`,
    [],
    5000,
  );
  const constraints = await context.read(
    `SELECT n.nspname,t.relname,c.conname,c.contype::text,pg_get_constraintdef(c.oid) FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace WHERE ${visible} ORDER BY 1,2,3 LIMIT 5000`,
    [],
    5000,
  );
  const triggers = await context.read(
    `SELECT n.nspname,t.relname,g.tgname,pg_get_triggerdef(g.oid) FROM pg_trigger g JOIN pg_class t ON t.oid=g.tgrelid JOIN pg_namespace n ON n.oid=t.relnamespace WHERE NOT g.tgisinternal AND ${visible} LIMIT 2000`,
    [],
    2000,
  );
  const policies = await context.read(
    `SELECT schemaname,tablename,policyname,cmd,array_to_json(roles)::text,qual,with_check FROM pg_policies WHERE schemaname NOT LIKE 'pg_%' AND schemaname NOT IN ('information_schema','spernix_transfer','spernix_quota') LIMIT 2000`,
    [],
    2000,
  );
  const functions = await context.read(
    `SELECT n.nspname,p.proname,pg_get_function_identity_arguments(p.oid),pg_get_function_result(p.oid) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE p.prokind IN ('f','p') AND ${visible} ORDER BY 1,2 LIMIT 2000`,
    [],
    2000,
  );
  const enums = await context.read(
    `SELECT n.nspname,t.typname,json_agg(e.enumlabel ORDER BY e.enumsortorder)::text FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace JOIN pg_enum e ON e.enumtypid=t.oid WHERE ${visible} GROUP BY n.nspname,t.typname LIMIT 2000`,
    [],
    2000,
  );
  const extensions = await context.read(
    'SELECT extname,extversion FROM pg_extension ORDER BY extname',
    [],
    2000,
  );
  return {
    tables,
    indexes: indexes.rows.map((r) => ({
      schema: r[0]!,
      table: r[1]!,
      name: r[2]!,
      definition: r[3]!,
      valid: r[6] === 'true',
      primary: r[4] === 'true',
      unique: r[5] === 'true',
    })),
    constraints: constraints.rows.map((r) => ({
      schema: r[0]!,
      table: r[1]!,
      name: r[2]!,
      type: r[3]!,
      definition: r[4]!,
    })),
    triggers: triggers.rows.map((r) => ({
      schema: r[0]!,
      table: r[1]!,
      name: r[2]!,
      definition: r[3]!,
    })),
    policies: policies.rows.map((r) => ({
      schema: r[0]!,
      table: r[1]!,
      name: r[2]!,
      command: r[3]!,
      roles: JSON.parse(r[4]!),
      qual: r[5] ?? null,
      check: r[6] ?? null,
    })),
    functions: functions.rows.map((r) => ({
      schema: r[0]!,
      name: r[1]!,
      arguments: r[2]!,
      returns: r[3]!,
    })),
    enums: enums.rows.map((r) => ({ schema: r[0]!, name: r[1]!, values: JSON.parse(r[2]!) })),
    extensions: extensions.rows.map((r) => ({ name: r[0]!, version: r[1]! })),
  };
}
