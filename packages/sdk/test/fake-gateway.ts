import { WebSocketServer, type WebSocket } from 'ws';

/** A server that speaks the gateway's realtime protocol. */
export class FakeGateway {
  readonly wss: WebSocketServer;
  readonly urls: string[] = [];
  readonly received: Record<string, any>[] = [];
  readonly sockets = new Set<WebSocket>();
  ignorePings = false;
  ignoreSubscriptions = false;
  rejectKeys = new Set<string>();
  failTables = new Set<string>();
  closeWith: number | null = null;

  private constructor(wss: WebSocketServer) {
    this.wss = wss;
    wss.on('connection', (ws, req) => {
      this.urls.push(req.url ?? '');
      const key = new URL(req.url ?? '/', 'http://x').searchParams.get('apikey') ?? '';
      if (this.closeWith) return void ws.close(this.closeWith, 'closed by test');
      if (this.rejectKeys.has(key)) return void ws.close(4401, 'unauthorized');
      this.sockets.add(ws);
      ws.on('close', () => this.sockets.delete(ws));
      ws.send(JSON.stringify({ type: 'ready', role: 'anon', limits: {} }));
      ws.on('message', (data) => {
        const message = JSON.parse(data.toString());
        this.received.push(message);
        if (message.type === 'ping') {
          if (!this.ignorePings) ws.send(JSON.stringify({ type: 'pong' }));
        } else if (message.type === 'subscribe') {
          if (this.ignoreSubscriptions) return;
          if (this.failTables.has(message.table)) {
            ws.send(JSON.stringify({ type: 'error', id: message.id, message: 'The table is not published for realtime' }));
          } else {
            ws.send(JSON.stringify({ type: 'subscribed', id: message.id, table: message.table }));
          }
        } else if (message.type === 'unsubscribe') {
          ws.send(JSON.stringify({ type: 'unsubscribed', id: message.id }));
        }
      });
    });
  }

  static async start(): Promise<FakeGateway> {
    const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await new Promise<void>((resolve) => wss.once('listening', () => resolve()));
    return new FakeGateway(wss);
  }

  get url(): string {
    const { port } = this.wss.address() as { port: number };
    return `http://127.0.0.1:${port}`;
  }

  subscriptions(): Record<string, any>[] {
    return this.received.filter((m) => m.type === 'subscribe');
  }

  send(message: unknown): void {
    for (const ws of this.sockets) ws.send(JSON.stringify(message));
  }

  /** Delivers a change to the subscription the client made for `table`. */
  emit(
    subscriptionId: string,
    change: { event: string; table: string; new?: unknown; old?: unknown; seq?: number; truncated?: boolean },
  ): void {
    this.send({
      type: 'event',
      id: subscriptionId,
      event: change.event,
      table: change.table,
      new: change.new ?? null,
      old: change.old ?? null,
      commit_seq: change.seq ?? 1,
      ...(change.truncated ? { truncated: true } : {}),
    });
  }

  /** Kills every connection without a close frame, like a network failure. */
  drop(): void {
    for (const ws of this.sockets) ws.terminate();
  }

  async stop(): Promise<void> {
    this.drop();
    await new Promise<void>((resolve) => this.wss.close(() => resolve()));
  }
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function until(check: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('condition not met in time');
    await sleep(10);
  }
}
