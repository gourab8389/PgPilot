import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { REALTIME_EVENTS, REALTIME_LIMITS, TABLE_REF_PATTERN, type AgentRealtimeChange, type RealtimeEvent } from '@pg-pilot/types';
import { WebSocketServer, type WebSocket } from 'ws';
import { z } from 'zod';
import { AgentClient } from './agent';
import { authenticate, extractToken, type Principal } from './auth';
import type { DirectoryLike, ProjectInfo } from './directory';
import type { Metrics } from './limits';

/** Close codes of the realtime protocol. */
export const CLOSE = {
  unauthorized: 4401,
  forbidden: 4403,
  overLimit: 4429,
  badProtocol: 4400,
} as const;

const MAX_SUBSCRIPTIONS = 20;
const HEARTBEAT_MS = 25_000;

const clientMessage = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('subscribe'),
    id: z.string().min(1).max(64),
    table: z.string().regex(TABLE_REF_PATTERN),
    events: z.array(z.enum(REALTIME_EVENTS)).min(1).max(3).optional(),
    /** Only rows where `column` equals `eq` (compared as text). */
    filter: z.object({ column: z.string().regex(/^[a-z_][a-z0-9_]{0,62}$/), eq: z.union([z.string(), z.number(), z.boolean()]) }).optional(),
  }),
  z.object({ type: z.literal('unsubscribe'), id: z.string().min(1).max(64) }),
  z.object({ type: z.literal('ping') }),
]);

interface Subscription {
  table: string;
  events: Set<RealtimeEvent>;
  filter?: { column: string; eq: string };
}

interface Connection {
  ws: WebSocket;
  principal: Principal;
  subs: Map<string, Subscription>;
  alive: boolean;
}

interface ProjectStream {
  project: ProjectInfo;
  connections: Set<Connection>;
  abort?: AbortController;
  retry?: NodeJS.Timeout;
  /** Deliveries run one after the other, so events reach a client in the order they were committed. */
  order: Promise<void>;
  /** Resolves when the agent's stream is listening: a client is told "ready" only after that. */
  live: Promise<void>;
  markLive: () => void;
}

/**
 * The public WebSocket `/realtime/v1/websocket` and the single signed stream per project to the
 * agent behind it. Row data is read per subscriber role by the agent, so row security applies.
 */
export class RealtimeGateway {
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 });
  private readonly streams = new Map<string, ProjectStream>();
  private heartbeat?: NodeJS.Timeout;

  constructor(
    private readonly directory: DirectoryLike,
    private readonly agent: AgentClient,
    private readonly metrics: Metrics,
    private readonly resolveRef: (req: IncomingMessage) => string | null,
    /** Publishes the connection count of a project (read by the API for the usage bar). */
    private readonly report: (ref: string, count: number) => void = () => undefined,
  ) {
    this.heartbeat = setInterval(() => this.beat(), HEARTBEAT_MS);
    this.heartbeat.unref();
  }

  connectionCount(ref: string): number {
    return this.streams.get(ref)?.connections.size ?? 0;
  }

  async close(): Promise<void> {
    clearInterval(this.heartbeat);
    for (const stream of this.streams.values()) {
      stream.abort?.abort();
      clearTimeout(stream.retry);
      for (const connection of stream.connections) connection.ws.close(1001, 'server shutting down');
    }
    this.streams.clear();
    this.wss.close();
  }

  /** Called for every HTTP upgrade on /realtime/v1. */
  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    const ref = this.resolveRef(req);
    this.wss.handleUpgrade(req, socket, head, (ws) => {
      void this.accept(ws, req, ref);
    });
  }

  private async accept(ws: WebSocket, req: IncomingMessage, ref: string | null): Promise<void> {
    const started = Date.now();
    const reject = (code: number, reason: string) => {
      ws.close(code, reason);
      if (ref) this.metrics.record(ref, 'realtime', code, Date.now() - started);
    };
    // Unknown refs and bad keys look the same: unauthorized.
    const project = ref ? await this.directory.get(ref).catch(() => null) : null;
    const url = new URL(req.url ?? '/', 'http://localhost');
    const token = url.searchParams.get('apikey') ?? extractToken(req.headers);
    const principal = project && token ? authenticate(token, project) : null;
    if (!project || !principal) return reject(CLOSE.unauthorized, 'unauthorized');
    if (!project.realtime.enabled || project.status !== 'ACTIVE' || !project.instanceId) {
      return reject(CLOSE.forbidden, 'realtime is not enabled');
    }
    const stream = this.stream(project);
    if (stream.connections.size >= REALTIME_LIMITS[project.tier].connections) {
      return reject(CLOSE.overLimit, 'too many connections');
    }
    const connection: Connection = { ws, principal, subs: new Map(), alive: true };
    stream.connections.add(connection);
    this.report(project.ref, stream.connections.size);
    this.ensureStreaming(stream);
    // Events committed before the agent listens would be lost: wait (briefly) until it does.
    await Promise.race([stream.live, new Promise<void>((resolve) => setTimeout(resolve, 5000).unref())]);
    if (ws.readyState !== ws.OPEN) return;

    ws.on('pong', () => (connection.alive = true));
    ws.on('message', (data) => void this.onMessage(stream, connection, data.toString()));
    ws.on('close', () => {
      stream.connections.delete(connection);
      this.report(project.ref, stream.connections.size);
      if (stream.connections.size === 0) this.stopStream(project.ref, stream);
    });
    ws.on('error', () => undefined);
    this.send(connection, { type: 'ready', role: principal.role, limits: REALTIME_LIMITS[project.tier] });
  }

  private stream(project: ProjectInfo): ProjectStream {
    let stream = this.streams.get(project.ref);
    if (!stream) {
      let markLive: () => void = () => undefined;
      const live = new Promise<void>((resolve) => (markLive = resolve));
      stream = { project, connections: new Set(), order: Promise.resolve(), live, markLive };
      this.streams.set(project.ref, stream);
    }
    stream.project = project;
    return stream;
  }

  private stopStream(ref: string, stream: ProjectStream): void {
    stream.abort?.abort();
    clearTimeout(stream.retry);
    this.streams.delete(ref);
  }

  private send(connection: Connection, message: unknown): void {
    if (connection.ws.readyState === connection.ws.OPEN) connection.ws.send(JSON.stringify(message));
  }

  private async onMessage(stream: ProjectStream, connection: Connection, raw: string): Promise<void> {
    let parsed: z.infer<typeof clientMessage>;
    try {
      parsed = clientMessage.parse(JSON.parse(raw));
    } catch {
      this.send(connection, { type: 'error', message: 'Invalid message' });
      return;
    }
    if (parsed.type === 'ping') return this.send(connection, { type: 'pong' });
    if (parsed.type === 'unsubscribe') {
      connection.subs.delete(parsed.id);
      return this.send(connection, { type: 'unsubscribed', id: parsed.id });
    }
    // Reread the project: the table may have been published a moment ago.
    stream.project = (await this.directory.get(stream.project.ref).catch(() => null)) ?? stream.project;
    const published = stream.project.realtime.tables.includes(parsed.table);
    if (!published) {
      return this.send(connection, { type: 'error', id: parsed.id, message: 'The table is not published for realtime' });
    }
    if (connection.subs.size >= MAX_SUBSCRIPTIONS && !connection.subs.has(parsed.id)) {
      return this.send(connection, { type: 'error', id: parsed.id, message: 'Too many subscriptions' });
    }
    connection.subs.set(parsed.id, {
      table: parsed.table,
      events: new Set(parsed.events ?? REALTIME_EVENTS),
      filter: parsed.filter ? { column: parsed.filter.column, eq: String(parsed.filter.eq) } : undefined,
    });
    this.send(connection, { type: 'subscribed', id: parsed.id, table: parsed.table });
  }

  private beat(): void {
    for (const stream of this.streams.values()) {
      for (const connection of stream.connections) {
        if (!connection.alive) {
          connection.ws.terminate();
          continue;
        }
        connection.alive = false;
        connection.ws.ping();
        this.send(connection, { type: 'heartbeat', at: Date.now() });
      }
    }
  }

  // --- the stream from the agent ----------------------------------------------------------------------------

  private ensureStreaming(stream: ProjectStream): void {
    if (stream.abort) return;
    const { project } = stream;
    const abort = new AbortController();
    stream.abort = abort;
    stream.live = new Promise<void>((resolve) => (stream.markLive = resolve));
    const path = `/v1/realtime/${project.instanceId}/stream`;
    const { url, init } = this.agent.signed(project.agentUrl!, 'GET', path);
    void (async () => {
      try {
        const response = await fetch(url, { ...init, signal: abort.signal });
        if (!response.ok || !response.body) throw new Error('stream refused');
        const decoder = new TextDecoder();
        let buffer = '';
        for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
          buffer += decoder.decode(chunk, { stream: true });
          let end: number;
          while ((end = buffer.indexOf('\n\n')) >= 0) {
            const block = buffer.slice(0, end);
            buffer = buffer.slice(end + 2);
            const event = /^event: (.+)$/m.exec(block)?.[1];
            const data = /^data: (.+)$/m.exec(block)?.[1];
            if (!event || !data) continue;
            if (event === 'change') this.enqueue(stream, JSON.parse(data) as AgentRealtimeChange);
            else if (event === 'ready') stream.markLive();
            else if (event === 'reconnect') this.broadcast(stream, { type: 'reconnect', reason: 'source reconnected' });
          }
        }
      } catch {
        // fall through to the retry below
      }
      if (abort.signal.aborted) return;
      stream.abort = undefined;
      // Events during the gap are not replayed: tell clients to refetch.
      this.broadcast(stream, { type: 'reconnect', reason: 'stream interrupted' });
      if (stream.connections.size > 0) {
        stream.retry = setTimeout(() => this.ensureStreaming(stream), 1500);
        stream.retry.unref();
      }
    })();
  }

  private broadcast(stream: ProjectStream, message: unknown): void {
    for (const connection of stream.connections) this.send(connection, message);
  }

  /**
   * The visibility questions of a change start at once (the agent answers several in parallel), the
   * deliveries happen strictly in arrival order.
   */
  private enqueue(stream: ProjectStream, change: AgentRealtimeChange): void {
    const table = `${change.schema}.${change.table}`;
    // One visibility question per distinct subscriber identity, not per connection.
    const answers = new Map<string, Promise<{ visible: boolean; row: Record<string, unknown> | null; truncated?: boolean } | null>>();
    const ask = (connection: Connection) => {
      const identity = `${connection.principal.role}:${String(connection.principal.claims.sub ?? '')}`;
      let answer = answers.get(identity);
      if (!answer) {
        answer = this.agent
          .visible(stream.project.agentUrl!, stream.project.instanceId!, {
            role: connection.principal.role,
            claims: connection.principal.claims,
            op: change.op,
            schema: change.schema,
            table: change.table,
            pk: change.pk,
          })
          .catch(() => null);
        answers.set(identity, answer);
      }
      return answer;
    };
    // Ask now for everyone who is subscribed to this table and event.
    for (const connection of stream.connections) {
      for (const sub of connection.subs.values()) {
        if (sub.table === table && sub.events.has(change.op)) void ask(connection);
      }
    }
    stream.order = stream.order.then(() => this.deliver(stream, change, table, ask)).catch(() => undefined);
  }

  private async deliver(
    stream: ProjectStream,
    change: AgentRealtimeChange,
    table: string,
    ask: (connection: Connection) => Promise<{ visible: boolean; row: Record<string, unknown> | null; truncated?: boolean } | null>,
  ): Promise<void> {
    for (const connection of stream.connections) {
      for (const [id, sub] of connection.subs) {
        if (sub.table !== table || !sub.events.has(change.op)) continue;
        const result = await ask(connection);
        if (!result?.visible) continue;
        const row = result.row ?? change.pk;
        if (sub.filter) {
          const value = row[sub.filter.column];
          if (value === undefined || String(value) !== sub.filter.eq) continue;
        }
        this.send(connection, {
          type: 'event',
          id,
          event: change.op,
          table,
          new: change.op === 'DELETE' ? null : row,
          // Old rows are limited to the primary key.
          old: change.op === 'INSERT' ? null : change.pk,
          commit_seq: change.seq,
          // The row was too large to send: only the primary key is in `new`; refetch it.
          ...(result.truncated ? { truncated: true } : {}),
        });
      }
    }
  }
}
