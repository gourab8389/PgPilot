import { describe, expect, it } from 'vitest';
import { createClient } from '../src';
import { json, KEY, mockFetch, query, REST, URL_BASE } from './helpers';

const setup = (...answers: Parameters<typeof mockFetch>) => {
  const mock = mockFetch(...answers);
  const client = createClient(URL_BASE, KEY, { fetch: mock.fetch, retry: false });
  return { client, ...mock };
};
const last = (calls: ReturnType<typeof mockFetch>['calls']) => calls[calls.length - 1]!;

describe('select and filters', () => {
  it('sends the key, the version header and the right path', async () => {
    const { client, calls } = setup(json([{ id: 1 }]));
    const { data, error } = await client.from('notes').select();
    expect(error).toBeNull();
    expect(data).toEqual([{ id: 1 }]);
    const call = last(calls);
    expect(call.method).toBe('GET');
    expect(call.url.startsWith(`${REST}/notes?`)).toBe(true);
    expect(call.headers.apikey).toBe(KEY);
    expect(call.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(call.headers['x-spernix-client']).toMatch(/^spernix-js\/\d+\.\d+\.\d+$/);
    expect(query(call)).toEqual([['select', '*']]);
  });

  it('cleans select strings but keeps quoted names and embedded resources', async () => {
    const { client, calls } = setup(json([]));
    await client.from('notes').select('id, title ,  author:users ( name , email ),  "weird name"');
    expect(query(last(calls))).toEqual([['select', 'id,title,author:users(name,email),"weird name"']]);
    await client.from('notes').select('*, comments(*)');
    expect(query(last(calls))).toEqual([['select', '*,comments(*)']]);
    await client.from('notes').select('id, data->>title, meta->tags->0');
    expect(query(last(calls))).toEqual([['select', 'id,data->>title,meta->tags->0']]);
  });

  it.each([
    ['eq', (b: any) => b.eq('a', 1), 'a', 'eq.1'],
    ['neq', (b: any) => b.neq('a', 'x'), 'a', 'neq.x'],
    ['gt', (b: any) => b.gt('a', 5), 'a', 'gt.5'],
    ['gte', (b: any) => b.gte('a', 5), 'a', 'gte.5'],
    ['lt', (b: any) => b.lt('a', 5), 'a', 'lt.5'],
    ['lte', (b: any) => b.lte('a', 5), 'a', 'lte.5'],
    ['like', (b: any) => b.like('a', 'x%'), 'a', 'like.x%'],
    ['ilike', (b: any) => b.ilike('a', '%X%'), 'a', 'ilike.%X%'],
    ['is null', (b: any) => b.is('a', null), 'a', 'is.null'],
    ['is true', (b: any) => b.is('a', true), 'a', 'is.true'],
    ['is false', (b: any) => b.is('a', false), 'a', 'is.false'],
    ['in', (b: any) => b.in('a', [1, 2, 3]), 'a', 'in.(1,2,3)'],
    ['not eq', (b: any) => b.not('a', 'eq', 'done'), 'a', 'not.eq.done'],
    ['not is', (b: any) => b.not('a', 'is', null), 'a', 'not.is.null'],
    ['not in', (b: any) => b.not('a', 'in', [1, 2]), 'a', 'not.in.(1,2)'],
    ['or', (b: any) => b.or('a.eq.1,b.gt.2'), 'or', '(a.eq.1,b.gt.2)'],
    ['filter', (b: any) => b.filter('a', 'cs', '{1,2}'), 'a', 'cs.{1,2}'],
    ['null value', (b: any) => b.eq('a', null), 'a', 'eq.null'],
    ['boolean value', (b: any) => b.eq('a', false), 'a', 'eq.false'],
    ['date value', (b: any) => b.gt('a', new Date('2026-01-02T03:04:05.000Z')), 'a', 'gt.2026-01-02T03:04:05.000Z'],
  ])('%s', async (_name, apply, column, expression) => {
    const { client, calls } = setup(json([]));
    await apply(client.from('notes').select('id'));
    expect(query(last(calls))).toContainEqual([column, expression]);
  });

  it('match() adds one eq per key and filters combine', async () => {
    const { client, calls } = setup(json([]));
    await client.from('notes').select('id').match({ a: 1, b: 'two' }).gt('c', 3);
    expect(query(last(calls))).toEqual([['select', 'id'], ['a', 'eq.1'], ['b', 'eq.two'], ['c', 'gt.3']]);
  });

  it('encodes reserved characters, unicode and spaces in values and column names', async () => {
    const { client, calls } = setup(json([]));
    const tricky = 'a&b=c#d?e/f+g%h é 日本 "q" \'s\' ;x';
    await client.from('notes').select('id').eq('title', tricky).eq('we ird&col', 'v');
    const call = last(calls);
    // On the wire there is nothing that could end or split the value.
    const raw = call.url.slice(call.url.indexOf('?') + 1);
    expect(raw.split('&')).toHaveLength(3);
    expect(query(call)).toEqual([['select', 'id'], ['title', `eq.${tricky}`], ['we ird&col', 'eq.v']]);
    expect(raw).not.toMatch(/\s/);
  });

  it('quotes in() items that contain commas, parentheses, quotes, colons, backslashes or spaces', async () => {
    const { client, calls } = setup(json([]));
    await client.from('notes').select('id').in('t', ['plain', 'a,b', 'c(d)', 'say "hi"', 'back\\slash', 'x:y', 'sp ace', '', 'null', 'true', 5]);
    const value = query(last(calls)).find(([k]) => k === 't')![1];
    expect(value).toBe('in.(plain,"a,b","c(d)","say \\"hi\\"","back\\\\slash","x:y","sp ace","","null","true",5)');
  });

  it('or() accepts quoted values and a foreign table prefix', async () => {
    const { client, calls } = setup(json([]));
    await client.from('notes').select('*, comments(*)').or('title.eq."a,b",body.ilike.%x%', { foreignTable: 'comments' });
    expect(query(last(calls))).toContainEqual(['comments.or', '(title.eq."a,b",body.ilike.%x%)']);
  });

  it('supports JSON path columns in filters and order', async () => {
    const { client, calls } = setup(json([]));
    await client.from('notes').select('id').eq('data->>kind', 'x').order('data->>kind');
    expect(query(last(calls))).toEqual([['select', 'id'], ['data->>kind', 'eq.x'], ['order', 'data->>kind.asc']]);
  });
});

describe('order, limit, range, count', () => {
  it('orders by several columns with direction and nulls placement', async () => {
    const { client, calls } = setup(json([]));
    await client.from('notes').select('id').order('a', { ascending: false, nullsFirst: true }).order('b').order('c', { nullsFirst: false });
    expect(query(last(calls)).find(([k]) => k === 'order')![1]).toBe('a.desc.nullsfirst,b.asc,c.asc.nullslast');
  });

  it('limit and range become limit/offset, range is inclusive', async () => {
    const { client, calls } = setup(json([]));
    await client.from('notes').select('id').limit(10);
    expect(query(last(calls))).toContainEqual(['limit', '10']);
    await client.from('notes').select('id').range(20, 29);
    expect(query(last(calls))).toEqual(expect.arrayContaining([['offset', '20'], ['limit', '10']]));
    await client.from('notes').select('*, comments(*)').limit(3, { foreignTable: 'comments' }).order('at', { foreignTable: 'comments' });
    expect(query(last(calls))).toEqual(expect.arrayContaining([['comments.limit', '3'], ['comments.order', 'at.asc']]));
  });

  it('count sends Prefer and reads Content-Range (including 206 and unknown totals)', async () => {
    const { client, calls } = setup(
      json([{ id: 1 }], { status: 206, headers: { 'content-range': '0-0/42' } }),
      json([], { headers: { 'content-range': '*/0' } }),
      json([{ id: 1 }], { headers: { 'content-range': '0-0/*' } }),
    );
    const a = await client.from('notes').select('id', { count: 'exact' }).range(0, 0);
    expect(last(calls).headers.prefer).toBe('count=exact');
    expect(a).toMatchObject({ count: 42, status: 206, error: null });
    const b = await client.from('notes').select('id', { count: 'planned' });
    expect(b.count).toBe(0);
    const c = await client.from('notes').select('id', { count: 'estimated' });
    expect(c.count).toBeNull();
    expect(last(calls).headers.prefer).toBe('count=estimated');
  });

  it('head: true sends HEAD and returns only the count', async () => {
    const { client, calls } = setup(new Response(null, { status: 200, headers: { 'content-range': '*/7' } }));
    const result = await client.from('notes').select('*', { count: 'exact', head: true });
    expect(last(calls).method).toBe('HEAD');
    expect(result).toMatchObject({ data: null, count: 7, error: null });
  });
});

describe('writes', () => {
  it('insert: POST, return=minimal by default, nothing returned', async () => {
    const { client, calls } = setup(new Response(null, { status: 201 }));
    const result = await client.from('notes').insert({ title: 'a' });
    const call = last(calls);
    expect(call.method).toBe('POST');
    expect(call.headers.prefer).toBe('return=minimal');
    expect(call.body).toEqual({ title: 'a' });
    expect(call.headers['content-type']).toBe('application/json');
    expect(result).toMatchObject({ data: null, error: null, status: 201 });
  });

  it('insert with returning or .select() returns rows; bulk insert lists the union of columns', async () => {
    const { client, calls } = setup(json([{ id: 1, title: 'a' }], { status: 201 }));
    const viaOption = await client.from('notes').insert([{ title: 'a' }, { title: 'b', body: 'x' }], { returning: 'representation' });
    expect(last(calls).headers.prefer).toBe('return=representation');
    expect(query(last(calls))).toEqual([['columns', '"title","body"']]);
    expect(viaOption.data).toEqual([{ id: 1, title: 'a' }]);
    await client.from('notes').insert({ title: 'a' }).select('id, title');
    expect(last(calls).headers.prefer).toBe('return=representation');
    expect(query(last(calls))).toContainEqual(['select', 'id,title']);
  });

  it('insert defaultToNull:false asks for column defaults on missing keys; count is passed on', async () => {
    const { client, calls } = setup(new Response(null, { status: 201 }));
    await client.from('notes').insert([{ a: 1 }, { b: 2 }], { defaultToNull: false, count: 'exact' });
    expect(last(calls).headers.prefer).toBe('return=minimal,count=exact,missing=default');
  });

  it('upsert: merge-duplicates by default, ignore-duplicates on request, on_conflict', async () => {
    const { client, calls } = setup(new Response(null, { status: 201 }));
    await client.from('notes').upsert({ id: 1, title: 'a' }, { onConflict: 'id' });
    expect(last(calls).headers.prefer).toBe('return=minimal,resolution=merge-duplicates');
    expect(query(last(calls))).toEqual([['on_conflict', 'id']]);
    await client.from('notes').upsert([{ id: 1, title: 'a' }], { ignoreDuplicates: true, returning: 'representation' });
    expect(last(calls).headers.prefer).toBe('return=representation,resolution=ignore-duplicates');
  });

  it('update and delete use PATCH/DELETE with the filters', async () => {
    const { client, calls } = setup(new Response(null, { status: 204 }));
    await client.from('notes').update({ title: 'b' }).eq('id', 1);
    expect(last(calls)).toMatchObject({ method: 'PATCH', body: { title: 'b' } });
    expect(query(last(calls))).toEqual([['id', 'eq.1']]);
    await client.from('notes').delete().in('id', [1, 2]);
    expect(last(calls).method).toBe('DELETE');
    expect(query(last(calls))).toEqual([['id', 'in.(1,2)']]);
  });

  it('update(...).select() returns the changed rows', async () => {
    const { client } = setup(json([{ id: 1, title: 'b' }]));
    const { data } = await client.from('notes').update({ title: 'b' }).eq('id', 1).select();
    expect(data).toEqual([{ id: 1, title: 'b' }]);
  });
});

describe('single and maybeSingle', () => {
  it('single asks for an object and returns it', async () => {
    const { client, calls } = setup(json({ id: 1 }));
    const { data } = await client.from('notes').select().eq('id', 1).single();
    expect(last(calls).headers.accept).toBe('application/vnd.pgrst.object+json');
    expect(data).toEqual({ id: 1 });
  });

  it('single with zero or many rows is an error with code PGRST116', async () => {
    const { client } = setup(json({ code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned', details: 'The result contains 0 rows', hint: null }, { status: 406 }));
    const { data, error } = await client.from('notes').select().eq('id', 9).single();
    expect(data).toBeNull();
    expect(error).toMatchObject({ code: 'PGRST116', status: 406, details: 'The result contains 0 rows' });
  });

  it('maybeSingle returns null for no rows, the row for one, an error for many', async () => {
    const { client } = setup(json([]), json([{ id: 1 }]), json([{ id: 1 }, { id: 2 }]));
    expect((await client.from('notes').select().maybeSingle()).data).toBeNull();
    expect((await client.from('notes').select().maybeSingle()).data).toEqual({ id: 1 });
    const many = await client.from('notes').select().maybeSingle();
    expect(many.data).toBeNull();
    expect(many.error).toMatchObject({ code: 'PGRST116' });
  });
});

describe('rpc', () => {
  it('POSTs the arguments as JSON', async () => {
    const { client, calls } = setup(json(3));
    const { data } = await client.rpc('add', { a: 1, b: 2 });
    expect(last(calls)).toMatchObject({ method: 'POST', body: { a: 1, b: 2 } });
    expect(last(calls).url).toBe(`${REST}/rpc/add`);
    expect(data).toBe(3);
  });

  it('get:true puts arguments in the query string, arrays as Postgres literals', async () => {
    const { client, calls } = setup(json([{ id: 1 }]));
    await client.rpc('find', { ids: [1, 2], q: 'a b', tags: ['x"y', 'z'] }, { get: true }).limit(5);
    const call = last(calls);
    expect(call.method).toBe('GET');
    expect(query(call)).toEqual([['ids', '{1,2}'], ['q', 'a b'], ['tags', '{"x\\"y","z"}'], ['limit', '5']]);
  });

  it('head:true and count work, filters apply to set returning functions', async () => {
    const { client, calls } = setup(new Response(null, { status: 200, headers: { 'content-range': '*/9' } }));
    const result = await client.rpc('list_all', undefined, { head: true, count: 'exact' }).eq('x', 1);
    expect(last(calls).method).toBe('HEAD');
    expect(result.count).toBe(9);
  });
});

describe('schema and url handling', () => {
  it('sends Accept-Profile for reads and Content-Profile for writes only when a schema is set', async () => {
    const mock = mockFetch(json([]), new Response(null, { status: 201 }));
    const client = createClient(URL_BASE, KEY, { fetch: mock.fetch, retry: false, schema: 'tenant_a' });
    await client.from('notes').select();
    expect(mock.calls[0]!.headers['accept-profile']).toBe('tenant_a');
    await client.from('notes').insert({ a: 1 });
    expect(mock.calls[1]!.headers['content-profile']).toBe('tenant_a');
    const plain = setup(json([]));
    await plain.client.from('notes').select();
    expect(plain.calls[0]!.headers['accept-profile']).toBeUndefined();
  });

  it('keeps a path in the project url (development: /p/<ref>) and trims slashes', async () => {
    const mock = mockFetch(json([]));
    const client = createClient('http://localhost:4200/p/abcdefghijklmnopqrst//', KEY, { fetch: mock.fetch });
    await client.from('a b').select();
    expect(mock.calls[0]!.url).toBe('http://localhost:4200/p/abcdefghijklmnopqrst/rest/v1/a%20b?select=*');
  });

  it('rejects a bad url or missing key at once', () => {
    expect(() => createClient('not a url', KEY)).toThrowError(/not a valid project URL/);
    expect(() => createClient('ftp://x.example.com', KEY)).toThrowError(/http/);
    expect(() => createClient(URL_BASE, '')).toThrowError(/key is required/);
  });

  it('uses the end user token instead of the key in Authorization, keeps apikey', async () => {
    const mock = mockFetch(json([]), json([]));
    const client = createClient(URL_BASE, KEY, { fetch: mock.fetch });
    client.auth.setSession({ access_token: 'user.jwt.token' });
    await client.from('notes').select();
    expect(mock.calls[0]!.headers.authorization).toBe('Bearer user.jwt.token');
    expect(mock.calls[0]!.headers.apikey).toBe(KEY);
    expect(client.auth.getSession()).toEqual({ access_token: 'user.jwt.token' });
    client.auth.clearSession();
    await client.from('notes').select();
    expect(mock.calls[1]!.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(client.auth.getSession()).toBeNull();
  });
});
