/* eslint-disable @typescript-eslint/no-explicit-any */
import { SpernixError } from './errors';
import { normalizeUrl } from './url';

/**
 * Realtime over the gateway's WebSocket (`/realtime/v1/websocket`).
 *
 * DELIVERY IS AT MOST ONCE WITH NO REPLAY. Events that happen while the socket is down are lost.
 * After every reconnect (and when the server says `reconnect`) the channel's `onReconnect` hooks run:
 * refetch what you show there.
 */

export type RealtimeEvent = 'INSERT' | 'UPDATE' | 'DELETE';
export type SubscribeStatus = 'SUBSCRIBED' | 'CHANNEL_ERROR' | 'TIMED_OUT' | 'CLOSED';

export interface ChangePayload<Row = Record<string, any>> {
  eventType: RealtimeEvent;
  schema: string;
  table: string;
  /** The row after INSERT/UPDATE; `null` for DELETE. Only the primary key when `truncated`. */
  new: Row | null;
  /** The primary key of the row for UPDATE and DELETE; `null` for INSERT. */
  old: Partial<Row> | null;
  /** Counter of the server's change stream, for ordering inside one connection. */
  commitSeq: number;
  /** The row was too large to send: refetch it. */
  truncated: boolean;
}

export interface ChangeFilter {
  event: RealtimeEvent | '*';
  schema?: string;
  table: string;
  /** `column=eq.value` (the gateway supports one equality filter per subscription). */
  filter?: string;
}

export interface WebSocketLike {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((event: any) => void) | null;
  onmessage: ((event: { data: any }) => void) | null;
  onclose: ((event: { code: number; reason?: string }) => void) | null;
  onerror: ((event: any) => void) | null;
}
export type WebSocketConstructor = new (url: string) => WebSocketLike;

export interface RealtimeOptions {
  WebSocket?: WebSocketConstructor;
  /** Milliseconds between pings (default 20 000). */
  heartbeatMs?: number;
  /** A ping without any answer for this long drops the socket (default 10 000). */
  heartbeatTimeoutMs?: number;
  reconnect?: { baseMs?: number; maxMs?: number; random?: () => number };
  /** Time to wait for the server to confirm a subscription (default 10 000). */
  subscribeTimeoutMs?: number;
}

interface Listener {
  id: string;
  filter: ChangeFilter;
  callback: (payload: ChangePayload) => void;
  acked: boolean;
}

const FATAL_CLOSE = new Set([4401, 4403, 4400]);
const OPEN = 1;

let counter = 0;
const nextId = () => `l${(counter += 1)}`;

export class RealtimeChannel {
  /** @internal */
  readonly listeners: Listener[] = [];
  private readonly reconnectHooks: (() => void)[] = [];
  private statusCallback?: (status: SubscribeStatus, error?: SpernixError) => void;
  private timer?: ReturnType<typeof setTimeout>;
  private refetchAfterAck = false;
  /** @internal */
  joined = false;

  constructor(
    readonly name: string,
    private readonly client: RealtimeClient,
  ) {}

  on<Row = Record<string, any>>(
    type: 'postgres_changes',
    filter: ChangeFilter,
    callback: (payload: ChangePayload<Row>) => void,
  ): this {
    if (type !== 'postgres_changes')
      throw new SpernixError('invalid_argument', `Unknown event type "${String(type)}"`);
    const parsed = parseFilter(filter.filter);
    if (filter.filter && !parsed) {
      throw new SpernixError(
        'invalid_argument',
        'Only filters of the form "column=eq.value" are supported',
      );
    }
    this.listeners.push({
      id: nextId(),
      filter,
      callback: callback as (payload: ChangePayload) => void,
      acked: false,
    });
    if (this.joined)
      this.client._subscribeListener(this, this.listeners[this.listeners.length - 1]!);
    return this;
  }

  /** Runs after the socket reconnected or the server said events may have been missed. Refetch there. */
  onReconnect(hook: () => void): this {
    this.reconnectHooks.push(hook);
    return this;
  }

  subscribe(callback?: (status: SubscribeStatus, error?: SpernixError) => void): this {
    this.statusCallback = callback;
    if (this.joined) return this;
    this.joined = true;
    this._awaiting(false);
    this.client._join(this);
    return this;
  }

  /** @internal A new socket must confirm every subscription before refetching. */
  _awaiting(reconnected: boolean): void {
    this.refetchAfterAck ||= reconnected;
    for (const listener of this.listeners) listener.acked = false;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      if (!this.listeners.every((l) => l.acked)) this._status('TIMED_OUT');
    }, this.client._subscribeTimeout);
  }

  unsubscribe(): void {
    clearTimeout(this.timer);
    this.joined = false;
    this.client._leave(this);
    this._status('CLOSED');
  }

  /** @internal */
  _status(status: SubscribeStatus, error?: SpernixError): void {
    if ((status === 'CLOSED' && !this.joined) || status === 'CHANNEL_ERROR')
      clearTimeout(this.timer);
    this.statusCallback?.(status, error);
  }
  /** @internal */
  _acked(): void {
    if (this.listeners.every((l) => l.acked)) {
      clearTimeout(this.timer);
      this._status('SUBSCRIBED');
      if (this.refetchAfterAck) {
        this.refetchAfterAck = false;
        this._missed();
      }
    }
  }
  /** @internal */
  _missed(): void {
    for (const hook of this.reconnectHooks) hook();
  }
}

function parseFilter(text: string | undefined): { column: string; eq: string } | null {
  if (!text) return null;
  const match = /^([a-z_][a-z0-9_]*)=eq\.(.*)$/i.exec(text);
  return match ? { column: match[1]!, eq: match[2]! } : null;
}

export class RealtimeClient {
  private socket: WebSocketLike | null = null;
  private channels = new Set<RealtimeChannel>();
  private ready = false;
  private attempts = 0;
  private wantOpen = false;
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  private pingTimer?: ReturnType<typeof setInterval>;
  private pongTimer?: ReturnType<typeof setTimeout>;
  private everConnected = false;
  private readonly WS: WebSocketConstructor;
  /** @internal */
  readonly _subscribeTimeout: number;
  private readonly heartbeatMs: number;
  private readonly heartbeatTimeoutMs: number;
  private readonly baseMs: number;
  private readonly maxMs: number;
  private readonly random: () => number;
  private readonly wsUrl: string;

  constructor(
    url: string,
    private readonly apiKey: string,
    private readonly getToken: () => string | null = () => null,
    options: RealtimeOptions = {},
  ) {
    const base = normalizeUrl(url).replace(/^http/, 'ws');
    this.wsUrl = `${base}/realtime/v1/websocket`;
    const WS = options.WebSocket ?? (globalThis as { WebSocket?: WebSocketConstructor }).WebSocket;
    if (!WS) {
      throw new SpernixError(
        'no_websocket',
        'No WebSocket available. Pass one in the options, for example the one from the "ws" package.',
      );
    }
    this.WS = WS;
    this.heartbeatMs = options.heartbeatMs ?? 20_000;
    this.heartbeatTimeoutMs = options.heartbeatTimeoutMs ?? 10_000;
    this._subscribeTimeout = options.subscribeTimeoutMs ?? 10_000;
    this.baseMs = options.reconnect?.baseMs ?? 500;
    this.maxMs = options.reconnect?.maxMs ?? 15_000;
    this.random = options.reconnect?.random ?? Math.random;
  }

  channel(name: string): RealtimeChannel {
    return new RealtimeChannel(name, this);
  }

  removeChannel(channel: RealtimeChannel): void {
    channel.unsubscribe();
  }

  /** Closes the socket and every channel; nothing reconnects until a channel subscribes again. */
  disconnect(): void {
    this.wantOpen = false;
    clearTimeout(this.reconnectTimer);
    this.stopHeartbeat();
    this.ready = false;
    const socket = this.socket;
    this.socket = null;
    for (const channel of this.channels) {
      channel.joined = false;
      for (const listener of channel.listeners) listener.acked = false;
      channel._status('CLOSED');
    }
    this.channels.clear();
    socket?.close(1000, 'client closed');
  }

  /** Reconnect with the current token (after `auth.setAccessToken`). */
  refreshAuth(): void {
    if (!this.socket) return;
    this.dropSocket(1000, 'token changed');
    this.connect();
  }

  // -- called by channels ---------------------------------------------------------------------------

  /** @internal */
  _join(channel: RealtimeChannel): void {
    this.channels.add(channel);
    this.wantOpen = true;
    if (!this.socket) this.connect();
    else if (this.ready)
      for (const listener of channel.listeners) this._subscribeListener(channel, listener);
  }
  /** @internal */
  _leave(channel: RealtimeChannel): void {
    this.channels.delete(channel);
    for (const listener of channel.listeners)
      this.sendJson({ type: 'unsubscribe', id: listener.id });
    if (this.channels.size === 0) this.disconnect();
  }
  /** @internal */
  _subscribeListener(_channel: RealtimeChannel, listener: Listener): void {
    if (!this.ready) return;
    const parsed = parseFilter(listener.filter.filter);
    const events = listener.filter.event === '*' ? undefined : [listener.filter.event];
    this.sendJson({
      type: 'subscribe',
      id: listener.id,
      table: `${listener.filter.schema ?? 'public'}.${listener.filter.table}`,
      ...(events ? { events } : {}),
      ...(parsed ? { filter: parsed } : {}),
    });
  }

  // -- socket -----------------------------------------------------------------------------------------

  private connect(): void {
    clearTimeout(this.reconnectTimer);
    const token = this.getToken() ?? this.apiKey;
    // Browsers cannot set headers on a WebSocket, so the gateway reads the key from the query string.
    const socket = new this.WS(`${this.wsUrl}?apikey=${encodeURIComponent(token)}`);
    this.socket = socket;
    this.ready = false;
    socket.onmessage = (event) => this.onMessage(socket, String(event.data));
    socket.onerror = () => undefined;
    socket.onclose = (event) => this.onClose(socket, event.code, event.reason ?? '');
  }

  private onMessage(socket: WebSocketLike, raw: string): void {
    if (socket !== this.socket) return;
    this.heardFromServer();
    let message: { type?: string; [key: string]: any };
    try {
      message = JSON.parse(raw);
    } catch {
      return;
    }
    switch (message.type) {
      case 'ready': {
        this.ready = true;
        this.attempts = 0;
        const reconnected = this.everConnected;
        this.everConnected = true;
        this.startHeartbeat();
        for (const channel of this.channels) channel._awaiting(reconnected);
        for (const channel of this.channels)
          for (const listener of channel.listeners) this._subscribeListener(channel, listener);
        break;
      }
      case 'subscribed': {
        for (const channel of this.channels) {
          const listener = channel.listeners.find((l) => l.id === message.id);
          if (listener) {
            listener.acked = true;
            channel._acked();
          }
        }
        break;
      }
      case 'error': {
        for (const channel of this.channels) {
          if (channel.listeners.some((l) => l.id === message.id)) {
            channel._status(
              'CHANNEL_ERROR',
              new SpernixError('realtime_error', String(message.message ?? 'Subscription failed')),
            );
          }
        }
        break;
      }
      case 'event': {
        const [schema = 'public', table = ''] = String(message.table ?? '').split('.');
        const payload: ChangePayload = {
          eventType: message.event,
          schema,
          table,
          new: message.new ?? null,
          old: message.old ?? null,
          commitSeq: Number(message.commit_seq ?? 0),
          truncated: message.truncated === true,
        };
        for (const channel of this.channels) {
          for (const listener of channel.listeners) {
            if (listener.id === message.id) listener.callback(payload);
          }
        }
        break;
      }
      case 'reconnect':
        for (const channel of this.channels) channel._missed();
        break;
      default:
        break; // pong, heartbeat and anything newer are fine
    }
  }

  private onClose(socket: WebSocketLike, code: number, reason: string): void {
    if (socket !== this.socket) return;
    this.socket = null;
    this.ready = false;
    this.stopHeartbeat();
    for (const channel of this.channels)
      for (const listener of channel.listeners) listener.acked = false;
    if (FATAL_CLOSE.has(code)) {
      this.wantOpen = false;
      const error = new SpernixError(
        code === 4401 ? 'unauthorized' : code === 4403 ? 'forbidden' : 'bad_request',
        code === 4401
          ? 'The realtime connection was refused: invalid or expired key'
          : reason || 'The realtime connection was refused',
        { status: code },
      );
      for (const channel of this.channels) channel._status('CHANNEL_ERROR', error);
      return;
    }
    for (const channel of this.channels) channel._status('CLOSED');
    if (this.wantOpen) this.scheduleReconnect(code === 4429);
  }

  private scheduleReconnect(slow: boolean): void {
    // Exponential backoff with full jitter; a connection limit (4429) waits at least the ceiling.
    const ceiling = Math.min(this.maxMs, this.baseMs * 2 ** this.attempts);
    const wait = slow
      ? this.maxMs
      : Math.floor(this.random() * ceiling) + Math.min(100, this.baseMs);
    this.attempts += 1;
    this.reconnectTimer = setTimeout(() => {
      if (this.wantOpen && !this.socket) this.connect();
    }, wait);
  }

  private dropSocket(code: number, reason: string): void {
    const socket = this.socket;
    this.socket = null;
    this.ready = false;
    this.stopHeartbeat();
    socket?.close(code, reason);
  }

  private sendJson(message: unknown): void {
    if (this.socket && this.socket.readyState === OPEN) this.socket.send(JSON.stringify(message));
  }

  // -- heartbeat ----------------------------------------------------------------------------------------

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.pingTimer = setInterval(() => {
      this.sendJson({ type: 'ping' });
      // One deadline per silence: later pings do not extend it.
      if (this.pongTimer !== undefined) return;
      this.pongTimer = setTimeout(() => {
        this.pongTimer = undefined;
        // Nothing came back: the connection is dead even if the socket says open.
        const socket = this.socket;
        if (!socket) return;
        this.onClose(socket, 4408, 'heartbeat timeout');
        try {
          socket.close(4000, 'heartbeat timeout');
        } catch {
          /* already closed */
        }
      }, this.heartbeatTimeoutMs);
    }, this.heartbeatMs);
  }

  private heardFromServer(): void {
    clearTimeout(this.pongTimer);
    this.pongTimer = undefined;
  }

  private stopHeartbeat(): void {
    clearInterval(this.pingTimer);
    clearTimeout(this.pongTimer);
    this.pongTimer = undefined;
  }
}
