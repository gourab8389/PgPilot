import { DataClient } from './client';
import { RealtimeClient, type RealtimeChannel, type RealtimeOptions } from './realtime';
import type { ClientOptions } from './result';
import { StorageClient } from './storage';
import type { GenericDatabase, UntypedDatabase } from './types';

export interface SpernixClientOptions extends ClientOptions {
  /** Pass `WebSocket` from "ws" on Node 20 (which has none). */
  WebSocket?: RealtimeOptions['WebSocket'];
  realtime?: Omit<RealtimeOptions, 'WebSocket'>;
}

/** `from`, `rpc`, `auth`, `channel`/`realtime` and `storage`. */
export class SpernixClient<
  Db extends GenericDatabase = UntypedDatabase,
  S extends keyof Db & string = 'public' & keyof Db,
> extends DataClient<Db, S> {
  readonly storage: StorageClient;
  private realtimeClient: RealtimeClient | null = null;

  constructor(
    private readonly projectUrl: string,
    key: string,
    private readonly clientOptions: SpernixClientOptions = {},
  ) {
    super(projectUrl, key, clientOptions);
    this.storage = new StorageClient(projectUrl, {
      ...clientOptions,
      apiKey: key,
      getAccessToken: () => this.auth.accessToken,
    });
    // A new token needs a new socket: browsers cannot change a WebSocket's credentials.
    this.auth.onChange(() => this.realtimeClient?.refreshAuth());
  }

  /** The realtime client (created on first use, so REST-only apps never need a WebSocket). */
  get realtime(): RealtimeClient {
    this.realtimeClient ??= new RealtimeClient(
      this.projectUrl,
      this.apiKey,
      () => this.auth.accessToken,
      {
        ...this.clientOptions.realtime,
        WebSocket: this.clientOptions.WebSocket,
      },
    );
    return this.realtimeClient;
  }

  channel(name: string): RealtimeChannel {
    return this.realtime.channel(name);
  }

  removeChannel(channel: RealtimeChannel): void {
    this.realtime.removeChannel(channel);
  }
}

export function createClient<Db extends GenericDatabase = UntypedDatabase>(
  url: string,
  key: string,
  options?: SpernixClientOptions,
): SpernixClient<Db> {
  return new SpernixClient<Db>(url, key, options);
}

export { AuthClient, DataClient } from './client';
export { SpernixError, isSpernixError } from './errors';
export { QueryBuilder, TableBuilder } from './query';
export type { RpcOptions, WriteOptions } from './query';
export { RealtimeChannel, RealtimeClient } from './realtime';
export type {
  ChangeFilter,
  ChangePayload,
  RealtimeEvent,
  RealtimeOptions,
  SubscribeStatus,
  WebSocketConstructor,
  WebSocketLike,
} from './realtime';
export type { ClientOptions, FetchLike, Result, RetryOptions } from './result';
export { StorageBucket, StorageClient } from './storage';
export type {
  StorageOptions,
  StorageBody,
  StorageResume,
  UploadOptions,
  StoredObject,
  StorageListing,
  BucketInfo,
} from './storage';
export type * from './types';
export { VERSION } from './version';
