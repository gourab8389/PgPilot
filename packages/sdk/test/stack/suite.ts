/**
 * The SDK against a real project (gateway, PostgREST, Postgres, realtime). The cases use no test
 * framework, so the same file runs in Node 24, Node 20 and in a browser page with the built bundle.
 */

export interface StackState {
  gatewayUrl: string;
  ref: string;
  anonKey: string;
  serviceKey: string;
  publicBucket: string;
  privateBucket: string;
  aliceToken: string;
  bobToken: string;
  publicObject: { path: string; text: string };
}

export interface T {
  equal(actual: unknown, expected: unknown, what?: string): void;
  ok(value: unknown, what?: string): void;
  match(actual: any, partial: Record<string, unknown>, what?: string): void;
  eventually(check: () => boolean, ms?: number, what?: string): Promise<void>;
}

export interface Env {
  createClient: (url: string, key: string, options?: any) => any;
  /** WebSocket constructor to pass to createClient (it records the sockets it makes). */
  WebSocket: any;
  /** Kills the live realtime connections without a clean goodbye. */
  dropSockets: () => void;
  stack: StackState;
}

export interface Case {
  name: string;
  run(env: Env, t: T): Promise<void>;
}

const run = Date.now().toString(36);
const title = (name: string) => `${name}-${run}`;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export const cases: Case[] = [];
const test = (name: string, fn: Case['run']) => void cases.push({ name, run: fn });

const anonOf = (env: Env, options: any = {}) =>
  env.createClient(env.stack.gatewayUrl, env.stack.anonKey, {
    WebSocket: env.WebSocket,
    ...options,
  });
const serviceOf = (env: Env, options: any = {}) =>
  env.createClient(env.stack.gatewayUrl, env.stack.serviceKey, {
    WebSocket: env.WebSocket,
    suppressBrowserKeyWarning: true,
    ...options,
  });

// -- writes and reads ---------------------------------------------------------------------------------

test('insert returns rows with returning/select, minimal by default', async (env, t) => {
  const anon = anonOf(env);
  const minimal = await anon.from('posts').insert({ title: title('minimal'), body: 'm' });
  t.equal(minimal.error, null, 'minimal insert error');
  t.equal(minimal.data, null, 'minimal insert data');
  const rep = await anon
    .from('posts')
    .insert({ title: title('rep'), body: 'r', owner: 'sdk' })
    .select('id, title');
  t.equal(rep.error, null);
  t.match(rep.data[0], { title: title('rep') });
  t.ok(typeof rep.data[0].id === 'number', 'id is a number');
  const bulk = await anon
    .from('posts')
    .insert([{ title: title('bulk-1') }, { title: title('bulk-2'), views: 5 }], {
      returning: 'representation',
      defaultToNull: false,
    });
  t.equal(bulk.error, null, 'bulk insert error');
  t.equal(bulk.data.length, 2, 'bulk insert');
  const nullViolation = await anon
    .from('posts')
    .insert([{ title: title('bulk-3') }, { title: title('bulk-4'), views: 5 }]);
  t.equal(
    nullViolation.error?.code,
    '23502',
    'missing keys become NULL by default (NOT NULL column refuses)',
  );
});

test('select with every filter, order, limit and range', async (env, t) => {
  const service = serviceOf(env);
  const tag = title('f');
  const rows = [1, 2, 3, 4, 5].map((n) => ({
    title: `${tag}-${n}`,
    views: n * 10,
    owner: n % 2 ? 'odd' : 'even',
    body: n === 5 ? null : `Body ${n}`,
  }));
  const created = await service.from('posts').insert(rows).select('title');
  t.equal(created.data.length, 5);
  const q = () =>
    service.from('posts').select('title, views').like('title', `${tag}-%`).order('views');
  t.equal(
    (await q().eq('views', 30)).data.map((r: any) => r.title),
    [`${tag}-3`],
  );
  t.equal((await q().neq('owner', 'odd')).data.length, 2);
  t.equal((await q().gt('views', 30)).data.length, 2);
  t.equal((await q().gte('views', 30)).data.length, 3);
  t.equal((await q().lt('views', 30)).data.length, 2);
  t.equal((await q().lte('views', 30)).data.length, 3);
  t.equal(
    (await service.from('posts').select('title').ilike('title', `${tag.toUpperCase()}-%`)).data
      .length,
    5,
    'ilike',
  );
  t.equal((await q().in('views', [10, 50])).data.length, 2);
  t.equal((await q().is('body', null)).data.length, 1, 'is null');
  t.equal((await q().not('owner', 'eq', 'odd')).data.length, 2, 'not');
  t.equal((await q().or('views.eq.10,views.eq.20')).data.length, 2, 'or');
  t.equal((await q().match({ owner: 'even', views: 20 })).data.length, 1, 'match');
  const newest = await service
    .from('posts')
    .select('title, views')
    .like('title', `${tag}-%`)
    .order('views', { ascending: false })
    .limit(2);
  t.equal(
    newest.data.map((r: any) => r.views),
    [50, 40],
    'order desc + limit',
  );
  t.equal(
    (await q().range(1, 2)).data.map((r: any) => r.views),
    [20, 30],
    'range',
  );
  const counted = await service
    .from('posts')
    .select('title', { count: 'exact' })
    .like('title', `${tag}-%`)
    .range(0, 1);
  t.equal(counted.count, 5, 'count');
  t.equal(counted.data.length, 2);
  const head = await service
    .from('posts')
    .select('*', { count: 'exact', head: true })
    .like('title', `${tag}-%`);
  t.equal(head.count, 5, 'head count');
  t.equal(head.data, null);
});

test('special characters survive the round trip (unicode, quotes, commas, reserved characters)', async (env, t) => {
  const service = serviceOf(env);
  const names = [
    title('é日本 "quoted" (paren), comma'),
    title('a&b=c#d?e/f+g%h'),
    title("o'brien; drop table"),
    title('back\\slash and  spaces'),
  ];
  t.equal((await service.from('posts').insert(names.map((n) => ({ title: n })))).error, null);
  for (const name of names) {
    const one = await service.from('posts').select('title').eq('title', name).single();
    t.equal(one.data?.title, name, `eq ${name}`);
  }
  const listed = await service.from('posts').select('title').in('title', names);
  t.equal(listed.data.length, 4, 'in() with commas, parentheses and quotes');
  const or = await service
    .from('posts')
    .select('title')
    .or(`title.eq."${names[0]!.replace(/"/g, '\\"')}",title.eq."${names[1]}"`);
  t.equal(or.data.length, 2, 'or() with quoted values');
});

test('single, maybeSingle, update, upsert and delete', async (env, t) => {
  const anon = anonOf(env);
  const name = title('crud');
  await anon.from('posts').insert({ title: name, views: 1 });
  const one = await anon.from('posts').select('*').eq('title', name).single();
  t.match(one.data, { title: name, views: 1 });
  const none = await anon.from('posts').select('*').eq('title', title('nope')).maybeSingle();
  t.equal(none.error, null);
  t.equal(none.data, null, 'maybeSingle without a row');
  const missing = await anon.from('posts').select('*').eq('title', title('nope')).single();
  t.equal(missing.error?.code, 'PGRST116', 'single without a row');
  const many = await anon
    .from('posts')
    .select('*')
    .like('title', `${title('crud')}%`)
    .maybeSingle();
  t.equal(many.error, null);

  const updated = await anon.from('posts').update({ views: 99 }).eq('title', name).select('views');
  t.equal(updated.data[0].views, 99);
  const upserted = await anon
    .from('posts')
    .upsert({ title: name, views: 100 }, { onConflict: 'title', returning: 'representation' });
  t.equal(upserted.error, null);
  t.equal(upserted.data[0].views, 100, 'upsert merges');
  const ignored = await anon
    .from('posts')
    .upsert({ title: name, views: 1 }, { onConflict: 'title', ignoreDuplicates: true });
  t.equal(ignored.error, null);
  t.equal(
    (await anon.from('posts').select('views').eq('title', name).single()).data.views,
    100,
    'ignoreDuplicates keeps the row',
  );
  const deleted = await anon.from('posts').delete().eq('title', name).select('title');
  t.equal(deleted.data.length, 1);
  t.equal(
    (await anon.from('posts').select('*').eq('title', name).maybeSingle()).data,
    null,
    'gone',
  );
});

test('json path selects, arrays and embedded resources', async (env, t) => {
  const service = serviceOf(env);
  const author = (
    await service
      .from('authors')
      .insert({ name: title('ann') })
      .select('id')
  ).data[0];
  const name = title('embedded');
  await service
    .from('posts')
    .insert({
      title: name,
      author_id: author.id,
      meta: { kind: 'note', n: { deep: 7 } },
      tags: ['a', 'b c'],
    });
  const json = await service
    .from('posts')
    .select('title, kind:meta->>kind, deep:meta->n->>deep')
    .eq('title', name)
    .single();
  t.match(json.data, { kind: 'note', deep: '7' });
  const byPath = await service
    .from('posts')
    .select('title')
    .eq('meta->>kind', 'note')
    .eq('title', name);
  t.equal(byPath.data.length, 1, 'filter on a json path');
  const embedded = await service
    .from('posts')
    .select('title, authors(name)')
    .eq('title', name)
    .single();
  t.equal(embedded.data.authors.name, title('ann'), 'embedded resource');
  const star = await service.from('posts').select('*, authors(*)').eq('title', name).single();
  t.equal(star.data.tags, ['a', 'b c']);
  t.equal(star.data.authors.id, author.id);
});

test('rpc: POST, GET, head+count and filters on set returning functions', async (env, t) => {
  const service = serviceOf(env);
  const sum = await service.rpc('add_numbers', { a: 2, b: 40 });
  t.equal(sum.error, null);
  t.equal(sum.data, 42);
  const viaGet = await service.rpc('add_numbers', { a: 1, b: 2 }, { get: true });
  t.equal(viaGet.data, 3, 'rpc via GET');
  const owner = title('rpc-owner');
  await service.from('posts').insert([
    { title: `${owner}-1`, owner },
    { title: `${owner}-2`, owner },
  ]);
  const set = await service.rpc('posts_by_owner', { owner_name: owner }).order('title');
  t.equal(set.data.length, 2);
  const limited = await service
    .rpc('posts_by_owner', { owner_name: owner }, { count: 'exact' })
    .limit(1);
  t.equal(limited.data.length, 1);
  t.equal(limited.count, 2, 'count over a set returning function');
});

// -- row security, errors, keys ---------------------------------------------------------------------------

test('row level security: anon sees only public rows, service_role sees all, anon cannot write a private row', async (env, t) => {
  const service = serviceOf(env);
  const anon = anonOf(env);
  const hidden = title('hidden');
  const shown = title('shown');
  await service.from('posts').insert([
    { title: hidden, is_public: false },
    { title: shown, is_public: true },
  ]);
  t.equal(
    (await anon.from('posts').select('title').in('title', [hidden, shown]).order('title')).data.map(
      (r: any) => r.title,
    ),
    [shown],
  );
  t.equal(
    (await service.from('posts').select('title').in('title', [hidden, shown])).data.length,
    2,
  );
  const blocked = await anon.from('posts').insert({ title: title('sneaky'), is_public: false });
  t.ok(blocked.error, 'anon insert of a private row is refused');
  t.equal(blocked.error.code, '42501');
});

test('errors: permission denied, constraint violation, bad filter, unknown table, wrong key', async (env, t) => {
  const anon = anonOf(env);
  const denied = await anon.from('secrets').select('*');
  t.equal(denied.data, null);
  t.equal(denied.error.code, '42501', 'permission denied');
  t.ok(denied.error.status === 401 || denied.error.status === 403, 'status 401/403');
  t.ok(denied.error.requestId, 'request id from the gateway');

  const name = title('dup');
  await anon.from('posts').insert({ title: name });
  const duplicate = await anon.from('posts').insert({ title: name });
  t.equal(duplicate.error.code, '23505', 'unique violation');
  t.equal(duplicate.error.status, 409);

  const badFilter = await anon.from('posts').select('*').filter('views', 'nope', 1);
  t.match(badFilter.error, { code: 'PGRST100', status: 400 });

  const unknown = await anon.from('does_not_exist').select('*');
  t.match(unknown.error, { status: 404 });

  const stranger = env.createClient(env.stack.gatewayUrl, 'not.a.real-key', { retry: false });
  const wrong = await stranger.from('posts').select('*');
  t.match(wrong.error, { code: 'unauthorized', status: 401 });

  const noExecute = await anon.rpc('add_numbers', { a: 1, b: 1 });
  t.equal(noExecute.error?.code, '42501', 'anon may not call a function nobody granted');

  let thrown: any = null;
  try {
    await anon.from('secrets').select('*').throwOnError();
  } catch (error) {
    thrown = error;
  }
  t.equal(thrown?.name, 'SpernixError', 'throwOnError throws');
});

test('abort signal cancels a request', async (env, t) => {
  const anon = anonOf(env, { retry: false });
  const controller = new AbortController();
  const pending = anon.from('posts').select('*').abortSignal(controller.signal);
  controller.abort();
  const result = await pending;
  t.equal(result.error?.code, 'aborted');
  const already = new AbortController();
  already.abort();
  t.equal(
    (await anon.from('posts').select('*').abortSignal(already.signal)).error?.code,
    'aborted',
  );
});

// -- realtime ------------------------------------------------------------------------------------------------

test('realtime: INSERT, UPDATE and DELETE arrive; a private row never reaches anon; filter works', async (env, t) => {
  const service = serviceOf(env);
  const anon = anonOf(env);
  const owner = title('rt');
  const events: any[] = [];
  const statuses: string[] = [];
  const deletes: any[] = [];
  const channel = anon
    .channel('posts-watch')
    .on(
      'postgres_changes',
      { event: '*', table: 'posts', filter: `owner=eq.${owner}` },
      (payload: any) => events.push(payload),
    )
    // A DELETE carries only the primary key, so a filter on another column cannot match it: no filter here.
    .on('postgres_changes', { event: 'DELETE', table: 'posts' }, (payload: any) =>
      deletes.push(payload),
    )
    .subscribe((status: string) => statuses.push(status));
  await t.eventually(() => statuses.includes('SUBSCRIBED'), 10_000, 'subscribed');

  const name = title('rt-row');
  await service.from('posts').insert({ title: name, owner });
  await t.eventually(() => events.length === 1, 8000, 'insert visibility read');
  await service.from('posts').insert({ title: title('rt-private'), owner, is_public: false });
  await service.from('posts').insert({ title: title('rt-other-owner'), owner: 'someone else' });
  await service.from('posts').update({ views: 7 }).eq('title', name);
  await t.eventually(() => events.length === 2, 8000, 'update visibility read');
  await service.from('posts').delete().eq('title', name);
  await t
    .eventually(() => events.length >= 2 && deletes.length >= 1, 8000, 'insert, update and delete')
    .catch((error: Error) => {
      throw new Error(
        `${error.message} (filtered: ${JSON.stringify(events.map((e) => e.eventType))}, deletes: ${deletes.length}, statuses: ${statuses.join()})`,
      );
    });
  await sleep(300);
  t.equal(
    events.map((e) => e.eventType),
    ['INSERT', 'UPDATE'],
    'only the public row of this owner, in order',
  );
  t.equal(events[0].new.title, name);
  t.equal(events[1].new.views, 7);
  t.equal(deletes[0].new, null);
  t.ok(deletes[0].old.id, 'DELETE carries the primary key');
  t.ok(events[0].commitSeq < events[1].commitSeq, 'ordered');
  anon.removeChannel(channel);
});

test('realtime: reconnects after a forced socket drop, resubscribes, runs onReconnect and delivers again', async (env, t) => {
  const service = serviceOf(env);
  const anon = anonOf(env, { realtime: { reconnect: { baseMs: 100, maxMs: 500 } } });
  const owner = title('drop');
  const events: any[] = [];
  const statuses: string[] = [];
  let refetched = 0;
  anon
    .channel('drop-watch')
    .on(
      'postgres_changes',
      { event: 'INSERT', table: 'posts', filter: `owner=eq.${owner}` },
      (payload: any) => events.push(payload),
    )
    .onReconnect(() => (refetched += 1))
    .subscribe((status: string) => statuses.push(status));
  await t.eventually(() => statuses.includes('SUBSCRIBED'), 10_000, 'first subscription');
  await service.from('posts').insert({ title: title('before-drop'), owner });
  await t.eventually(() => events.length === 1, 8000, 'event before the drop');

  env.dropSockets();
  await t.eventually(() => statuses.includes('CLOSED'), 5000, 'noticed the drop');
  await t.eventually(() => refetched === 1, 15_000, 'onReconnect (refetch) ran');
  await t.eventually(
    () => statuses.filter((s) => s === 'SUBSCRIBED').length === 2,
    15_000,
    'resubscribed',
  );
  await sleep(500);
  await service.from('posts').insert({ title: title('after-drop'), owner });
  await t.eventually(() => events.length === 2, 8000, 'event after the reconnect');
  anon.realtime.disconnect();
});

test('realtime: a wrong key is refused with a final error and no retry storm', async (env, t) => {
  const bad = env.createClient(env.stack.gatewayUrl, 'not.a.real-key', {
    WebSocket: env.WebSocket,
  });
  let error: any = null;
  bad
    .channel('x')
    .on('postgres_changes', { event: '*', table: 'posts' }, () => undefined)
    .subscribe((status: string, e: any) => {
      if (status === 'CHANNEL_ERROR') error = e;
    });
  await t.eventually(() => error !== null, 8000, 'refused');
  t.equal(error.code, 'unauthorized');
  bad.realtime.disconnect();
});

// -- storage -----------------------------------------------------------------------------------------------------

test('public storage: getPublicUrl, download, and a clean error for a missing object', async (env, t) => {
  const anon = anonOf(env);
  const bucket = anon.storage.from(env.stack.publicBucket);
  const url = bucket.getPublicUrl(env.stack.publicObject.path).data.publicUrl;
  t.ok(url.endsWith('/storage/v1/object/public/public-assets/docs/hello%20world.txt'), url);
  const direct = await fetch(url);
  t.equal(await direct.text(), env.stack.publicObject.text, 'the URL serves the object');
  const downloaded = await bucket.download(env.stack.publicObject.path);
  t.equal(downloaded.error, null);
  t.equal(await downloaded.data.text(), env.stack.publicObject.text);
  const missing = await bucket.download('nope/missing.txt');
  t.match(missing.error, { status: 404 });
  const upload = await bucket.upload('x.txt', new Blob(['x']));
  t.equal(upload.error.status, 403, 'public reads do not grant uploads');
});

test('storage: OWNER_ONLY users, progress, range, signed links, list/move/copy/remove and quota refusal', async (env, t) => {
  const client = anonOf(env);
  client.auth.setSession(env.stack.aliceToken);
  const bucket = client.storage.from(env.stack.privateBucket);
  const other = anonOf(env);
  other.auth.setSession(env.stack.bobToken);
  const bob = other.storage.from(env.stack.privateBucket);
  const path = title('owned') + '.txt';
  const progress: number[] = [];
  t.equal(
    (
      await bucket.upload(path, new Blob(['owner proof'], { type: 'text/plain' }), {
        onProgress: (p: number) => progress.push(p),
      })
    ).error,
    null,
    'upload',
  );
  t.equal(progress[0], 0);
  t.equal(progress.at(-1), 100);
  t.ok(progress.length >= 2);
  if (typeof window !== 'undefined')
    t.ok(
      progress.some((p) => p > 0 && p < 100),
      'browser reports native byte progress before completion',
    );
  t.equal((await bob.download(path)).error?.status, 403, 'other user read');
  t.equal(
    (await bob.upload(path, new Blob(['replace']), { contentType: 'text/plain', upsert: true }))
      .error?.status,
    403,
    'other user write',
  );
  t.equal((await bob.remove([path])).error?.status, 403, 'other user delete');
  t.equal(
    (await bob.list()).data.objects.some((o: any) => o.key === path),
    false,
    'owner filtered list',
  );
  const range = await bucket.download(path, { range: 'bytes=0-4' });
  t.equal(await range.data.text(), 'owner');
  const sign = await bucket.createSignedUrl(path, 60);
  t.equal(sign.error, null);
  t.equal(await (await fetch(sign.data.signedUrl)).text(), 'owner proof');
  const put = await bucket.createSignedUploadUrl(title('signed') + '.txt', {
    size: 4,
    contentType: 'text/plain',
  });
  t.equal(put.error, null);
  const signedPath = decodeURIComponent(new URL(put.data.signedUrl).pathname.split('/').at(-1)!);
  t.equal(
    (
      await bucket.uploadToSignedUrl(signedPath, put.data.signedUrl, new Blob(['test']), {
        contentType: 'text/plain',
      })
    ).error,
    null,
    'signed upload',
  );
  t.equal((await bucket.copy(path, path + '.copy')).error, null);
  t.equal((await bucket.move(path + '.copy', path + '.moved')).error, null);
  t.ok(
    (await bucket.list('', { search: 'owned', limit: 100 })).data.objects.some(
      (o: any) => o.key === path,
    ),
  );
  t.equal((await bucket.remove([path, path + '.moved', signedPath])).error, null);
  t.equal((await bucket.getBucket()).error, null);
  t.equal(
    (
      await bucket.createSignedUploadUrl('quota-proof', {
        size: 1024 ** 3 + 1,
        contentType: 'text/plain',
      })
    ).error?.status,
    413,
    'file/quota refusal before sign',
  );
});
test('storage: resumable multipart survives a forced network drop and explicit abort cleans parts', async (env, t) => {
  const base = anonOf(env);
  base.auth.setSession(env.stack.aliceToken);
  const body = new Blob([new Uint8Array(11 * 1024 ** 2)], { type: 'application/octet-stream' });
  let state: any;
  let drop = true;
  const flaky = anonOf(env, {
    retry: false,
    fetch: async (input: any, init: any) => {
      if (drop && init?.method === 'PUT' && String(input).endsWith('/2'))
        throw new TypeError('forced network drop');
      return fetch(input, init);
    },
  });
  flaky.auth.setSession(env.stack.aliceToken);
  const path = title('multipart');
  const files = flaky.storage.from(env.stack.privateBucket);
  const first = await files.upload(path, body, {
    multipartThreshold: 1,
    partSize: 5 * 1024 ** 2,
    concurrency: 1,
    onResume: (s: any) => (state = s),
  });
  t.equal(first.error?.code, 'network_error');
  t.equal(state.parts.length, 1, 'part one persisted');
  t.equal(
    (await base.storage.from(env.stack.privateBucket).download(path)).error?.status,
    403,
    'unfinished file invisible',
  );
  drop = false;
  const resumed = await files.upload(path, body, {
    resume: state,
    concurrency: 2,
    onResume: (s: any) => (state = s),
  });
  t.equal(resumed.error, null, 'resume completes');
  const downloaded = await base.storage.from(env.stack.privateBucket).download(path);
  t.equal(downloaded.data.size, body.size);
  const controller = new AbortController();
  let abortedState: any;
  const aborted = await files.upload(title('abort'), body, {
    multipartThreshold: 1,
    partSize: 5 * 1024 ** 2,
    signal: controller.signal,
    onResume: (s: any) => {
      abortedState = s;
      if (s.parts.length === 1) controller.abort();
    },
  });
  t.equal(aborted.error?.code, 'aborted');
  const status = await fetch(
    `${env.stack.gatewayUrl}/storage/v1/multipart/${env.stack.privateBucket}/${abortedState.uploadId}`,
    { headers: { apikey: env.stack.aliceToken } },
  );
  t.equal(status.status, 404, 'aborted session removed');
  await base.storage.from(env.stack.privateBucket).remove([path]);
});
