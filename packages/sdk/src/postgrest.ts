// Core: REST only. Import this when you do not need realtime or storage.
import { DataClient } from './client';
import type { ClientOptions } from './result';
import type { GenericDatabase, UntypedDatabase } from './types';

export function createDataClient<Db extends GenericDatabase = UntypedDatabase>(
  url: string,
  key: string,
  options?: ClientOptions,
): DataClient<Db> {
  return new DataClient<Db>(url, key, options);
}

export { AuthClient, DataClient } from './client';
export { SpernixError, isSpernixError } from './errors';
export { QueryBuilder, TableBuilder } from './query';
export type { RpcOptions, WriteOptions } from './query';
export type { ClientOptions, FetchLike, Result, RetryOptions } from './result';
export type * from './types';
export { VERSION } from './version';
