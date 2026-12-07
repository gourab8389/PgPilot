import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket as NodeWebSocket } from 'ws';
import { createClient } from '../src';
import {
  RealtimeClient,
  type ChangePayload,
  type RealtimeOptions,
  type SubscribeStatus,
} from '../src/realtime';
import { FakeGateway, sleep, until } from './fake-gateway';
import { KEY } from './helpers';

let gateway: FakeGateway;
const clients: RealtimeClient[] = [];

beforeEach(async () => {
  gateway = await FakeGateway.start();
});
afterEach(async () => {
  for (const client of clients.splice(0)) client.disconnect();
  await gateway.stop();
});

const make = (options: RealtimeOptions = {}, token: () => string | null = () => null) => {
  const client = new RealtimeClient(gateway.url, KEY, token, {
    WebSocket: NodeWebSocket as never,
    reconnect: { baseMs: 20, maxMs: 80, random: () => 0.5 },
    heartbeatMs: 60_000,
    ...options,
  });
  clients.push(client);
  return client;
};

describe('subscriptions', () => {
  it('waits for resubscription acknowledgement before the refetch hook and rearms timeouts', async () => {
    const client = make({ subscribeTimeoutMs: 100 });
    const statuses: SubscribeStatus[] = [];
    let refetched = 0;
    client
      .channel('c')
      .on('postgres_changes', { event: '*', table: 'notes' }, () => undefined)
      .onReconnect(() => {
        expect(statuses.at(-1)).toBe('SUBSCRIBED');
        refetched++;
      })
      .subscribe((status) => statuses.push(status));
    await until(() => statuses.includes('SUBSCRIBED'));
    gateway.ignoreSubscriptions = true;
    gateway.drop();
    await until(() => statuses.includes('TIMED_OUT'));
    expect(refetched).toBe(0);
    gateway.ignoreSubscriptions = false;
    gateway.drop();
    await until(() => refetched === 1);
  });

  it('disconnect clears channels and their timers until explicitly subscribed again', async () => {
    const client = make({ subscribeTimeoutMs: 60 });
    const statuses: SubscribeStatus[] = [];
    const channel = client
      .channel('c')
      .on('postgres_changes', { event: '*', table: 'notes' }, () => undefined)
      .subscribe((status) => statuses.push(status));
    await until(() => statuses.includes('SUBSCRIBED'));
    client.disconnect();
    expect(channel.joined).toBe(false);
    await sleep(100);
    expect(statuses.at(-1)).toBe('CLOSED');
    expect(gateway.urls).toHaveLength(1);
    channel.subscribe((status) => statuses.push(status));
    await until(() => statuses.filter((s) => s === 'SUBSCRIBED').length === 2);
  });
  it('connects with the key in the query string, subscribes and delivers typed events', async () => {
    const client = make();
    const statuses: SubscribeStatus[] = [];
    const events: ChangePayload[] = [];
    client
      .channel('notes')
      .on('postgres_changes', { event: 'INSERT', table: 'notes' }, (payload) =>
        events.push(payload),
      )
      .subscribe((status) => statuses.push(status));
    await until(() => statuses.includes('SUBSCRIBED'));
    expect(gateway.urls[0]).toBe(`/realtime/v1/websocket?apikey=${encodeURIComponent(KEY)}`);
    expect(gateway.subscriptions()[0]).toMatchObject({
      type: 'subscribe',
      table: 'public.notes',
      events: ['INSERT'],
    });

    gateway.emit(gateway.subscriptions()[0]!.id, {
      event: 'INSERT',
      table: 'public.notes',
      new: { id: 1, body: 'hi' },
      seq: 7,
    });
    await until(() => events.length === 1);
    expect(events[0]).toEqual({
      eventType: 'INSERT',
      schema: 'public',
      table: 'notes',
      new: { id: 1, body: 'hi' },
      old: null,
      commitSeq: 7,
      truncated: false,
    });
  });

  it('maps "*" to all events, parses eq filters, honours schema and delivers DELETE with the key only', async () => {
    const client = make();
    const seen: ChangePayload[] = [];
    client
      .channel('c')
      .on(
        'postgres_changes',
        { event: '*', schema: 'tenant', table: 'orders', filter: 'owner=eq.alice' },
        (p) => seen.push(p),
      )
      .subscribe();
    await until(() => gateway.subscriptions().length === 1);
    const sub = gateway.subscriptions()[0]!;
    expect(sub).toMatchObject({ table: 'tenant.orders', filter: { column: 'owner', eq: 'alice' } });
    expect(sub.events).toBeUndefined();
    gateway.emit(sub.id, {
      event: 'DELETE',
      table: 'tenant.orders',
      old: { id: 5 },
      truncated: true,
    });
    await until(() => seen.length === 1);
    expect(seen[0]).toMatchObject({
      eventType: 'DELETE',
      new: null,
      old: { id: 5 },
      truncated: true,
    });
  });

  it('rejects filters the gateway cannot do, before sending anything', () => {
    const client = make();
    const channel = client.channel('c');
    expect(() =>
      channel.on('postgres_changes', { event: '*', table: 't', filter: 'a=gt.5' }, () => undefined),
    ).toThrowError(/column=eq\.value/);
    expect(() =>
      channel.on('nope' as never, { event: '*', table: 't' }, () => undefined),
    ).toThrowError(/Unknown event type/);
  });

  it('reports a refused subscription as CHANNEL_ERROR with the server message', async () => {
    gateway.failTables.add('public.secret');
    const client = make();
    let error: any;
    client
      .channel('c')
      .on('postgres_changes', { event: '*', table: 'secret' }, () => undefined)
      .subscribe((status, e) => {
        if (status === 'CHANNEL_ERROR') error = e;
      });
    await until(() => error !== undefined);
    expect(error).toMatchObject({ code: 'realtime_error' });
    expect(error.message).toContain('not published');
  });

  it('times out when the server never confirms', async () => {
    const client = make({ subscribeTimeoutMs: 80 });
    gateway.closeWith = 1013;
    const statuses: SubscribeStatus[] = [];
    client
      .channel('c')
      .on('postgres_changes', { event: '*', table: 't' }, () => undefined)
      .subscribe((s) => statuses.push(s));
    await until(() => statuses.includes('TIMED_OUT'));
  });

  it('unsubscribe sends unsubscribe, reports CLOSED and closes the socket when no channel is left', async () => {
    const client = make();
    const statuses: SubscribeStatus[] = [];
    const channel = client
      .channel('c')
      .on('postgres_changes', { event: '*', table: 't' }, () => undefined)
      .subscribe((s) => statuses.push(s));
    await until(() => statuses.includes('SUBSCRIBED'));
    client.removeChannel(channel);
    await until(() => gateway.received.some((m) => m.type === 'unsubscribe'));
    expect(statuses.at(-1)).toBe('CLOSED');
    await until(() => gateway.sockets.size === 0);
  });

  it('adding a listener to a joined channel subscribes it', async () => {
    const client = make();
    const channel = client
      .channel('c')
      .on('postgres_changes', { event: '*', table: 'a' }, () => undefined)
      .subscribe();
    await until(() => gateway.subscriptions().length === 1);
    channel.on('postgres_changes', { event: 'UPDATE', table: 'b' }, () => undefined);
    await until(() => gateway.subscriptions().length === 2);
    expect(gateway.subscriptions()[1]).toMatchObject({ table: 'public.b', events: ['UPDATE'] });
  });
});

describe('reconnect', () => {
  it('reconnects after a dropped socket, resubscribes everything and runs onReconnect (refetch)', async () => {
    const client = make();
    const statuses: SubscribeStatus[] = [];
    let refetches = 0;
    const events: ChangePayload[] = [];
    client
      .channel('c')
      .on('postgres_changes', { event: '*', table: 'a' }, (p) => events.push(p))
      .on('postgres_changes', { event: '*', table: 'b' }, () => undefined)
      .onReconnect(() => (refetches += 1))
      .subscribe((s) => statuses.push(s));
    await until(() => gateway.subscriptions().length === 2);
    await until(() => statuses.filter((s) => s === 'SUBSCRIBED').length === 1);
    expect(refetches).toBe(0); // the first connect is not a reconnect

    gateway.drop();
    await until(() => gateway.subscriptions().length === 4);
    await until(() => refetches === 1);
    expect(statuses).toContain('CLOSED');
    await until(() => statuses.filter((s) => s === 'SUBSCRIBED').length === 2);
    // The subscriptions carry the same ids, so events keep reaching the same callbacks.
    gateway.emit(gateway.subscriptions()[2]!.id, {
      event: 'INSERT',
      table: 'public.a',
      new: { id: 9 },
    });
    await until(() => events.length === 1);
  });

  it('runs onReconnect when the server says events may have been missed', async () => {
    const client = make();
    let refetches = 0;
    client
      .channel('c')
      .on('postgres_changes', { event: '*', table: 'a' }, () => undefined)
      .onReconnect(() => (refetches += 1))
      .subscribe();
    await until(() => gateway.subscriptions().length === 1);
    gateway.send({ type: 'reconnect', reason: 'stream interrupted' });
    await until(() => refetches === 1);
  });

  it('keeps retrying with growing, jittered waits while the server refuses', async () => {
    gateway.closeWith = 1013;
    const client = make({ reconnect: { baseMs: 40, maxMs: 200, random: () => 1 } });
    client
      .channel('c')
      .on('postgres_changes', { event: '*', table: 'a' }, () => undefined)
      .subscribe();
    await until(() => gateway.urls.length >= 4, 5000);
  });

  it.each([
    [4401, 'unauthorized'],
    [4403, 'forbidden'],
    [4400, 'bad_request'],
  ])('close code %i is final: CHANNEL_ERROR %s and no reconnect', async (code, errorCode) => {
    gateway.closeWith = code;
    const client = make();
    let error: any;
    client
      .channel('c')
      .on('postgres_changes', { event: '*', table: 'a' }, () => undefined)
      .subscribe((s, e) => {
        if (s === 'CHANNEL_ERROR') error = e;
      });
    await until(() => error !== undefined);
    expect(error.code).toBe(errorCode);
    const attempts = gateway.urls.length;
    await sleep(250);
    expect(gateway.urls.length).toBe(attempts);
  });

  it('drops a silent connection after the heartbeat timeout and reconnects', async () => {
    gateway.ignorePings = true;
    const client = make({ heartbeatMs: 40, heartbeatTimeoutMs: 60 });
    client
      .channel('c')
      .on('postgres_changes', { event: '*', table: 'a' }, () => undefined)
      .subscribe();
    await until(() => gateway.urls.length >= 2, 4000);
    expect(gateway.received.some((m) => m.type === 'ping')).toBe(true);
  });

  it('answered pings keep the connection', async () => {
    const client = make({ heartbeatMs: 40, heartbeatTimeoutMs: 100 });
    client
      .channel('c')
      .on('postgres_changes', { event: '*', table: 'a' }, () => undefined)
      .subscribe();
    await until(() => gateway.received.filter((m) => m.type === 'ping').length >= 3);
    expect(gateway.urls).toHaveLength(1);
  });
});

describe('auth and options', () => {
  it('uses the access token instead of the key, and reconnects with a new token', async () => {
    let token: string | null = 'user-token-1';
    const client = make({}, () => token);
    client
      .channel('c')
      .on('postgres_changes', { event: '*', table: 'a' }, () => undefined)
      .subscribe();
    await until(() => gateway.urls.length === 1);
    expect(gateway.urls[0]).toContain('apikey=user-token-1');
    token = 'user-token-2';
    client.refreshAuth();
    await until(() => gateway.urls.length === 2);
    expect(gateway.urls[1]).toContain('apikey=user-token-2');
    await until(() => gateway.subscriptions().length === 2);
  });

  it('createClient wires auth changes to the socket and creates the socket lazily', async () => {
    const client = createClient(gateway.url, KEY, {
      WebSocket: NodeWebSocket as never,
      realtime: { reconnect: { baseMs: 20, maxMs: 40 } },
    });
    expect(gateway.urls).toHaveLength(0);
    client
      .channel('c')
      .on('postgres_changes', { event: '*', table: 'a' }, () => undefined)
      .subscribe();
    await until(() => gateway.urls.length === 1);
    client.auth.setAccessToken('fresh-token');
    await until(() => gateway.urls.length === 2);
    expect(gateway.urls[1]).toContain('apikey=fresh-token');
    client.realtime.disconnect();
  });

  it('explains how to get a WebSocket when the runtime has none', () => {
    const original = (globalThis as { WebSocket?: unknown }).WebSocket;
    (globalThis as { WebSocket?: unknown }).WebSocket = undefined;
    try {
      expect(() => new RealtimeClient(gateway.url, KEY)).toThrowError(/Pass one in the options/);
    } finally {
      (globalThis as { WebSocket?: unknown }).WebSocket = original;
    }
  });
});
