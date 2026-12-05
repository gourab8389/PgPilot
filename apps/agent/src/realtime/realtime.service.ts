import { EventEmitter } from 'node:events';
import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import {
  REALTIME_MAX_PAYLOAD_BYTES,
  TABLE_REF_PATTERN,
  type AgentRealtimeChange,
  type GatewayRole,
} from '@pg-pilot/types';
import { Client, escapeIdentifier, escapeLiteral } from 'pg';
import { AgentError } from '../common/agent-error';
import { KeyedMutex } from '../common/keyed-mutex';
import { dataApiRoles } from '../dataapi/dataapi.service';
import { InstancesService } from '../instances/instances.service';
import { ADMIN_ROLE, withClient, type Connection } from '../instances/tenant';

const QUERY_POOL_SIZE = 4;
const CHANNEL = 'spx_rt';
const IDLE_CLOSE_MS = 60_000;

const NOTIFY_FUNCTION = `
CREATE OR REPLACE FUNCTION spx_realtime.notify() RETURNS trigger LANGUAGE plpgsql AS $fn$
DECLARE r jsonb; pk jsonb := '{}'::jsonb; k text;
BEGIN
  IF TG_OP = 'DELETE' THEN r := to_jsonb(OLD); ELSE r := to_jsonb(NEW); END IF;
  FOREACH k IN ARRAY TG_ARGV LOOP pk := pk || jsonb_build_object(k, r -> k); END LOOP;
  PERFORM pg_notify('${CHANNEL}', jsonb_build_object('op', TG_OP, 'schema', TG_TABLE_SCHEMA, 'table', TG_TABLE_NAME, 'pk', pk)::text);
  RETURN NULL;
END
$fn$`;

interface Hub {
  emitter: EventEmitter;
  listen: Client | null;
  /** Small pool of connections that re-read rows as the subscriber's role. */
  queries: Client[];
  idle: Client[];
  waiting: ((client: Client) => void)[];
  /** Where and as whom to connect; refreshed whenever the listener connects. */
  target: { connection: Connection; roles: ReturnType<typeof dataApiRoles> } | null;
  seq: number;
  subscribers: number;
  closeTimer?: NodeJS.Timeout;
  reconnect?: NodeJS.Timeout;
  closed: boolean;
}

export interface VisibleRequest {
  role: GatewayRole;
  claims: Record<string, unknown>;
  schema: string;
  table: string;
  pk: Record<string, unknown>;
}

const splitRef = (ref: string): [string, string] => {
  if (!TABLE_REF_PATTERN.test(ref)) throw AgentError.badRequest('Invalid table name');
  const [schema, table] = ref.split('.') as [string, string];
  return [schema, table];
};

/**
 * Realtime without replication slots: row triggers send `{op, table, pk}` on a NOTIFY channel, the
 * agent keeps ONE listening connection per instance and streams the notifications to the
 * gateway. Row data is read per subscriber role at delivery time, so row security applies.
 * Nothing accumulates when no one is listening (no WAL retention, no slot).
 */
@Injectable()
export class RealtimeService implements OnModuleDestroy {
  private readonly logger = new Logger(RealtimeService.name);
  private readonly hubs = new Map<string, Hub>();
  private readonly lock = new KeyedMutex();

  constructor(private readonly instances: InstancesService) {}

  onModuleDestroy(): void {
    for (const [id, hub] of this.hubs) this.closeHub(id, hub);
  }

  private async connection(id: string) {
    const backend = await this.instances.backendOf(id);
    const connection: Connection = {
      port: backend.port,
      password: backend.adminPassword,
      database: backend.databaseName,
    };
    return { backend, connection, roles: dataApiRoles(backend.roleName) };
  }

  // --- publishing --------------------------------------------------------------------------------------

  /** Sets exactly these tables as published (triggers are added and removed). */
  async setTables(id: string, tables: string[]): Promise<{ tables: string[] }> {
    const refs = [...new Set(tables)].map(splitRef);
    const { connection } = await this.connection(id);
    return this.lock.run(id, () =>
      withClient(connection, async (client) => {
        await client.query('CREATE SCHEMA IF NOT EXISTS spx_realtime');
        await client.query(NOTIFY_FUNCTION);
        await client.query('GRANT USAGE ON SCHEMA spx_realtime TO PUBLIC');
        await client.query('GRANT EXECUTE ON FUNCTION spx_realtime.notify() TO PUBLIC');

        const wanted = new Set<string>();
        for (const [schema, table] of refs) {
          const pk = await client.query<{ name: string }>(
            `SELECT a.attname AS name
               FROM pg_index i
               JOIN pg_class c ON c.oid = i.indrelid
               JOIN pg_namespace n ON n.oid = c.relnamespace
               JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = ANY (i.indkey)
              WHERE n.nspname = $1 AND c.relname = $2 AND i.indisprimary AND c.relkind IN ('r','p')`,
            [schema, table],
          );
          if (pk.rowCount === 0) {
            throw AgentError.badRequest(
              `${schema}.${table} needs a primary key (or does not exist) to be published`,
            );
          }
          const target = `${escapeIdentifier(schema)}.${escapeIdentifier(table)}`;
          const args = pk.rows.map((row) => `'${row.name.replace(/'/g, "''")}'`).join(', ');
          await client.query(`DROP TRIGGER IF EXISTS spx_rt_notify ON ${target}`);
          await client.query(
            `CREATE TRIGGER spx_rt_notify AFTER INSERT OR UPDATE OR DELETE ON ${target}
               FOR EACH ROW EXECUTE FUNCTION spx_realtime.notify(${args})`,
          );
          wanted.add(`${schema}.${table}`);
        }
        const current = await client.query<{ schema: string; table: string }>(
          `SELECT n.nspname AS schema, c.relname AS "table"
             FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE t.tgname = 'spx_rt_notify' AND NOT t.tgisinternal`,
        );
        for (const row of current.rows) {
          if (!wanted.has(`${row.schema}.${row.table}`)) {
            await client.query(
              `DROP TRIGGER spx_rt_notify ON ${escapeIdentifier(row.schema)}.${escapeIdentifier(row.table)}`,
            );
          }
        }
        return { tables: [...wanted].sort() };
      }),
    );
  }

  /** Removes every trigger and the function. Nothing stays behind in the project's database. */
  async disable(id: string): Promise<void> {
    const hub = this.hubs.get(id);
    if (hub) this.closeHub(id, hub);
    let context;
    try {
      context = await this.connection(id);
    } catch (error) {
      if (error instanceof AgentError && error.status === 404) return;
      throw error;
    }
    await this.lock.run(id, () => this.dropTriggers(context.connection));
  }

  private async dropTriggers(connection: Connection): Promise<void> {
    await withClient(connection, async (client) => {
      const current = await client.query<{ schema: string; table: string }>(
        `SELECT n.nspname AS schema, c.relname AS "table"
           FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE t.tgname = 'spx_rt_notify' AND NOT t.tgisinternal`,
      );
      for (const row of current.rows) {
        await client.query(
          `DROP TRIGGER spx_rt_notify ON ${escapeIdentifier(row.schema)}.${escapeIdentifier(row.table)}`,
        );
      }
      await client.query('DROP SCHEMA IF EXISTS spx_realtime CASCADE');
    });
  }

  async status(id: string) {
    const { connection } = await this.connection(id);
    const tables = await withClient(connection, async (client) => {
      const rows = await client.query<{ ref: string }>(
        `SELECT n.nspname || '.' || c.relname AS ref
           FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE t.tgname = 'spx_rt_notify' AND NOT t.tgisinternal ORDER BY 1`,
      );
      return rows.rows.map((row) => row.ref);
    });
    const hub = this.hubs.get(id);
    return {
      tables,
      listening: Boolean(hub?.listen),
      subscribers: hub?.subscribers ?? 0,
      lastSeq: hub?.seq ?? 0,
    };
  }

  // --- the stream -----------------------------------------------------------------------------------------

  /** Subscribes to the instance's change notifications. Returns an unsubscribe function. */
  async subscribe(
    id: string,
    onChange: (change: AgentRealtimeChange) => void,
  ): Promise<() => void> {
    const hub = await this.hub(id);
    clearTimeout(hub.closeTimer);
    hub.subscribers++;
    hub.emitter.on('change', onChange);
    return () => {
      hub.emitter.off('change', onChange);
      hub.subscribers--;
      if (hub.subscribers <= 0) {
        hub.closeTimer = setTimeout(() => this.closeHub(id, hub), IDLE_CLOSE_MS);
        hub.closeTimer.unref();
      }
    };
  }

  private async hub(id: string): Promise<Hub> {
    // Fast path: the hub is up (most calls). No lock, no Docker round trip.
    const live = this.hubs.get(id);
    if (live && !live.closed && live.listen) return live;
    return this.lock.run(`hub:${id}`, async () => {
      let hub = this.hubs.get(id);
      if (hub && !hub.closed) {
        if (!hub.listen) await this.connectListener(id, hub);
        return hub;
      }
      hub = {
        emitter: new EventEmitter(),
        listen: null,
        queries: [],
        idle: [],
        waiting: [],
        target: null,
        seq: 0,
        subscribers: 0,
        closed: false,
      };
      hub.emitter.setMaxListeners(0);
      this.hubs.set(id, hub);
      await this.connectListener(id, hub);
      return hub;
    });
  }

  private async connectListener(id: string, hub: Hub): Promise<void> {
    const { backend, connection } = await this.connection(id);
    hub.target = { connection, roles: dataApiRoles(backend.roleName) };
    // The instance may have moved (new port): old query connections are dropped.
    for (const old of hub.queries) old.end().catch(() => undefined);
    hub.queries = [];
    hub.idle = [];
    const client = new Client({
      host: '127.0.0.1',
      port: connection.port,
      user: ADMIN_ROLE,
      password: connection.password,
      database: connection.database,
      connectionTimeoutMillis: 5000,
    });
    const lost = () => {
      if (hub.listen !== client) return;
      hub.listen = null;
      if (hub.closed) return;
      this.logger.warn(`Realtime listener for ${id} lost; reconnecting`);
      hub.reconnect = setTimeout(() => {
        if (hub.closed || hub.listen) return;
        this.connectListener(id, hub).catch(() => lost());
      }, 2000);
      hub.reconnect.unref();
      // Clients refetch after this: events during the gap are not replayed.
      hub.emitter.emit('reconnect');
    };
    client.on('error', lost);
    client.on('end', lost);
    client.on('notification', (message) => {
      if (message.channel !== CHANNEL || !message.payload) return;
      try {
        const parsed = JSON.parse(message.payload) as Omit<AgentRealtimeChange, 'seq'>;
        hub.emitter.emit('change', { ...parsed, seq: ++hub.seq } satisfies AgentRealtimeChange);
      } catch {
        // A malformed payload is dropped; the payload never contains row data.
      }
    });
    await client.connect();
    await client.query(`LISTEN ${CHANNEL}`);
    hub.listen = client;
  }

  private closeHub(id: string, hub: Hub): void {
    hub.closed = true;
    clearTimeout(hub.closeTimer);
    clearTimeout(hub.reconnect);
    hub.listen?.end().catch(() => undefined);
    for (const query of hub.queries) query.end().catch(() => undefined);
    hub.listen = null;
    hub.queries = [];
    hub.idle = [];
    hub.emitter.emit('close');
    if (this.hubs.get(id) === hub) this.hubs.delete(id);
  }

  /** Lets the gateway learn about reconnects and closes of an instance's stream. */
  async onControl(id: string, handler: (event: 'reconnect' | 'close') => void): Promise<() => void> {
    const hub = await this.hub(id);
    const reconnect = () => handler('reconnect');
    const close = () => handler('close');
    hub.emitter.on('reconnect', reconnect);
    hub.emitter.on('close', close);
    return () => {
      hub.emitter.off('reconnect', reconnect);
      hub.emitter.off('close', close);
    };
  }

  // --- visibility -------------------------------------------------------------------------------------------

  /**
   * Whether a subscriber of `role` may see this change, and the row to deliver. INSERT and
   * UPDATE re-read the row AS that role (row security applies), so nothing is delivered that the
   * REST API would not return. DELETE has no row left: it is delivered (primary key only) to roles that
   * can SELECT the table.
   */
  async visible(
    id: string,
    request: VisibleRequest & { op: 'INSERT' | 'UPDATE' | 'DELETE' },
  ): Promise<{ visible: boolean; row: Record<string, unknown> | null; truncated: boolean }> {
    const hub = await this.hub(id);
    const { roles } = hub.target!;
    const role =
      request.role === 'anon'
        ? roles.anon
        : request.role === 'authenticated'
          ? roles.authenticated
          : roles.service;
    const client = await this.acquire(hub);
    let broken = false;
    try {
      const qualified = `${escapeIdentifier(request.schema)}.${escapeIdentifier(request.table)}`;
      const claims = JSON.stringify({ ...request.claims, spx_role: request.role });
      // Round trip 1: switch role, set the claims, ask whether SELECT is allowed (one simple query).
      const prelude = (await client.query(
        `BEGIN; SET LOCAL ROLE ${escapeIdentifier(role)}; SELECT set_config('request.jwt.claims', ${escapeLiteral(claims)}, true); ` +
          `SELECT has_table_privilege(${escapeLiteral(role)}, ${escapeLiteral(qualified)}::regclass, 'SELECT') AS ok`,
      )) as unknown as { rows: { ok?: boolean }[] }[];
      const allowed = prelude[3]?.rows[0]?.ok === true;
      const columns = Object.keys(request.pk);
      if (!allowed || (request.op !== 'DELETE' && columns.length === 0)) {
        await client.query('ROLLBACK');
        return { visible: false, row: null, truncated: false };
      }
      if (request.op === 'DELETE') {
        await client.query('ROLLBACK');
        return { visible: true, row: request.pk, truncated: false };
      }
      // Round trip 2: read the row as that role (row security applies) and end the transaction.
      const where = columns
        .map((column) => `${escapeIdentifier(column)} = ${escapeLiteral(String(request.pk[column]))}`)
        .join(' AND ');
      const found = (await client.query(
        `SELECT to_jsonb(t) AS row FROM ${qualified} t WHERE ${where} LIMIT 1; ROLLBACK`,
      )) as unknown as { rows: { row: Record<string, unknown> }[] }[];
      const row = found[0]?.rows[0]?.row ?? null;
      if (!row) return { visible: false, row: null, truncated: false };
      if (Buffer.byteLength(JSON.stringify(row)) > REALTIME_MAX_PAYLOAD_BYTES) {
        return { visible: true, row: request.pk, truncated: true };
      }
      return { visible: true, row, truncated: false };
    } catch (error) {
      broken = true;
      throw error;
    } finally {
      if (broken) {
        // An aborted transaction or a lost connection: do not reuse this client.
        hub.queries = hub.queries.filter((candidate) => candidate !== client);
        client.end().catch(() => undefined);
        const next = hub.waiting.shift();
        if (next) void this.acquire(hub).then(next);
      } else {
        this.release(hub, client);
      }
    }
  }

  /** A query connection of the hub: an idle one, a new one (at most 4), or the next one freed. */
  private async acquire(hub: Hub): Promise<Client> {
    const idle = hub.idle.pop();
    if (idle) return idle;
    if (hub.queries.length < QUERY_POOL_SIZE) {
      const { connection } = hub.target!;
      const client = new Client({
        host: '127.0.0.1',
        port: connection.port,
        user: ADMIN_ROLE,
        password: connection.password,
        database: connection.database,
        connectionTimeoutMillis: 5000,
      });
      client.on('error', () => {
        hub.queries = hub.queries.filter((candidate) => candidate !== client);
        hub.idle = hub.idle.filter((candidate) => candidate !== client);
      });
      hub.queries.push(client);
      try {
        await client.connect();
      } catch (error) {
        hub.queries = hub.queries.filter((candidate) => candidate !== client);
        throw error;
      }
      return client;
    }
    return new Promise((resolve) => hub.waiting.push(resolve));
  }

  private release(hub: Hub, client: Client): void {
    const next = hub.waiting.shift();
    if (next) next(client);
    else hub.idle.push(client);
  }
}
