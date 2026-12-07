/* eslint-disable @typescript-eslint/no-explicit-any */

/** What `gen-types` emits, and what `createClient<Database>` expects. */
export interface GenericTable {
  Row: Record<string, any>;
  Insert: Record<string, any>;
  Update: Record<string, any>;
}
export interface GenericView {
  Row: Record<string, any>;
}
export interface GenericFunction {
  Args: Record<string, any> | undefined;
  Returns: any;
}
export interface GenericSchema {
  Tables: Record<string, GenericTable>;
  Views?: Record<string, GenericView>;
  Functions?: Record<string, GenericFunction>;
}
export type GenericDatabase = Record<string, GenericSchema>;

/** The database type when none is given: every table and function is loosely typed. */
export type UntypedDatabase = {
  public: {
    Tables: Record<string, { Row: Record<string, any>; Insert: Record<string, any>; Update: Record<string, any> }>;
    Views: Record<string, { Row: Record<string, any> }>;
    Functions: Record<string, { Args: Record<string, any> | undefined; Returns: any }>;
  };
};

export type SchemaName<Db> = keyof Db & string;
export type TableName<Db, S extends keyof Db & string> = Db[S] extends { Tables: infer T }
  ? keyof T & string
  : never;
export type ViewName<Db, S extends keyof Db & string> = Db[S] extends { Views: infer V } ? keyof V & string : never;
export type FunctionName<Db, S extends keyof Db & string> = Db[S] extends { Functions: infer F }
  ? keyof F & string
  : never;

export type RowOf<Db, S extends keyof Db & string, T extends string> = Db[S] extends { Tables: infer Ts }
  ? T extends keyof Ts
    ? Ts[T] extends { Row: infer R }
      ? R
      : never
    : Db[S] extends { Views: infer Vs }
      ? T extends keyof Vs
        ? Vs[T] extends { Row: infer R }
          ? R
          : never
        : never
      : never
  : never;
export type InsertOf<Db, S extends keyof Db & string, T extends string> = Db[S] extends { Tables: infer Ts }
  ? T extends keyof Ts
    ? Ts[T] extends { Insert: infer I }
      ? I
      : never
    : never
  : never;
export type UpdateOf<Db, S extends keyof Db & string, T extends string> = Db[S] extends { Tables: infer Ts }
  ? T extends keyof Ts
    ? Ts[T] extends { Update: infer U }
      ? U
      : never
    : never
  : never;

type Trim<S extends string> = S extends ` ${infer R}` ? Trim<R> : S extends `${infer R} ` ? Trim<R> : S;
type Columns<S extends string> = S extends `${infer A},${infer B}` ? Trim<A> | Columns<B> : Trim<S>;

/**
 * `select('*')` is the whole row, `select('id, title')` a Pick of those columns. Anything with an
 * embedded resource, a JSON path, an alias or a cast is `Record<string, unknown>`.
 */
export type SelectResult<Row, Q extends string> = Q extends '*'
  ? Row
  : Columns<Q> extends keyof Row
    ? Pick<Row, Columns<Q>>
    : Record<string, unknown>;

export type CountMode = 'exact' | 'planned' | 'estimated';

export type FilterOperator =
  | 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte' | 'like' | 'ilike' | 'in' | 'is'
  | 'cs' | 'cd' | 'ov' | 'sl' | 'sr' | 'nxl' | 'nxr' | 'adj' | 'fts' | 'plfts' | 'phfts' | 'wfts' | 'match' | 'imatch';
