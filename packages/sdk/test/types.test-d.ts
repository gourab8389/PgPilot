import { describe, expectTypeOf, it } from 'vitest';
import { createClient, type Result } from '../src';

type Database = {
  public: {
    Tables: {
      notes: {
        Row: { id: number; body: string; owner: string | null; is_public: boolean };
        Insert: { id?: number; body: string; owner?: string | null; is_public?: boolean };
        Update: { id?: number; body?: string; owner?: string | null; is_public?: boolean };
      };
      tags: {
        Row: { id: number; name: string };
        Insert: { id?: number; name: string };
        Update: { name?: string };
      };
    };
    Functions: {
      add: { Args: { a: number; b: number }; Returns: number };
    };
  };
};

const client = createClient<Database>('https://abcdefghijklmnopqrst.spernix.example.com', 'key');
type Note = Database['public']['Tables']['notes']['Row'];

describe('Database generic', () => {
  it('types select results by the table row', () => {
    const query = client.from('notes').select();
    expectTypeOf(query).toExtend<PromiseLike<Result<Note[]>>>();
    expectTypeOf(client.from('notes').select('*')).toExtend<PromiseLike<Result<Note[]>>>();
  });

  it('narrows select("a, b") to those columns and falls back for embeds', () => {
    expectTypeOf(client.from('notes').select('id, body')).toExtend<
      PromiseLike<Result<Pick<Note, 'id' | 'body'>[]>>
    >();
    expectTypeOf(client.from('notes').select('*, tags(*)')).toExtend<
      PromiseLike<Result<Record<string, unknown>[]>>
    >();
  });

  it('single and maybeSingle change the shape of data', () => {
    expectTypeOf(client.from('notes').select().single()).toExtend<PromiseLike<Result<Note>>>();
    expectTypeOf(client.from('notes').select().maybeSingle()).toExtend<
      PromiseLike<Result<Note | null>>
    >();
  });

  it('checks insert and update values against Insert and Update', () => {
    expectTypeOf(
      client.from('notes').insert({ body: 'x' }, { returning: 'representation' }),
    ).toExtend<PromiseLike<Result<Note[]>>>();
    expectTypeOf(
      client.from('notes').upsert({ body: 'x' }, { returning: 'representation' }),
    ).toExtend<PromiseLike<Result<Note[]>>>();
    expectTypeOf(
      client.from('notes').update({ body: 'x' }, { returning: 'representation' }),
    ).toExtend<PromiseLike<Result<Note[]>>>();
    expectTypeOf(client.from('notes').delete({ returning: 'representation' })).toExtend<
      PromiseLike<Result<Note[]>>
    >();
    client.from('notes').insert({ body: 'x' });
    client.from('notes').insert([{ body: 'x' }, { body: 'y', is_public: true }]);
    client.from('notes').update({ body: 'z' });
    // @ts-expect-error body is required on insert
    client.from('notes').insert({ is_public: true });
    // @ts-expect-error unknown column
    client.from('notes').insert({ body: 'x', nope: 1 });
    // @ts-expect-error wrong type
    client.from('notes').update({ is_public: 'yes' });
    expectTypeOf(client.from('notes').insert({ body: 'x' }).select()).toExtend<
      PromiseLike<Result<Note[]>>
    >();
  });

  it('checks filter values against the column type, with a string escape hatch for paths', () => {
    client.from('notes').select().eq('id', 1).eq('owner', null).eq('is_public', true);
    // @ts-expect-error id is a number
    client.from('notes').select().eq('id', 'one');
    client.from('notes').select().eq('data->>kind', 'x');
    client.from('notes').select().in('id', [1, 2]);
    // @ts-expect-error strings are not ids
    client.from('notes').select().in('id', ['a']);
  });

  it('only accepts known tables and functions', () => {
    // @ts-expect-error no such table
    client.from('missing');
    // @ts-expect-error no such function
    client.rpc('missing');
    expectTypeOf(client.rpc('add', { a: 1, b: 2 })).toExtend<PromiseLike<Result<number>>>();
    // @ts-expect-error missing argument
    client.rpc('add', { a: 1 });
  });

  it('without a Database generic everything is loosely typed', () => {
    const loose = createClient('https://abcdefghijklmnopqrst.spernix.example.com', 'key');
    loose.from('anything').select().eq('any', 1);
    loose.from('anything').insert({ whatever: true });
    expectTypeOf(loose.rpc('f', { x: 1 })).toExtend<PromiseLike<Result<unknown>>>();
  });

  it('realtime payloads are typed by the callback row type', () => {
    client.channel('c').on<Note>('postgres_changes', { event: '*', table: 'notes' }, (payload) => {
      expectTypeOf(payload.new).toEqualTypeOf<Note | null>();
      expectTypeOf(payload.eventType).toEqualTypeOf<'INSERT' | 'UPDATE' | 'DELETE'>();
    });
  });
});
