import { describe, it, expect } from 'vitest';
import { createClient } from '../src';
import { json, KEY, URL_BASE, mockFetch } from './helpers';
import type { StorageResume } from '../src/storage';

describe('storage transfers', () => {
  it('passes streams through without buffering and requires their exact size', async () => {
    const mock = mockFetch(json({ path: 'stream', size: 1 }));
    const files = createClient(URL_BASE, KEY, { fetch: mock.fetch }).storage.from('assets');
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new Uint8Array([1]));
        c.close();
      },
    });
    expect((await files.upload('stream', stream)).error?.code).toBe('invalid_argument');
    expect(mock.calls).toHaveLength(0);
    expect((await files.upload('stream', stream, { size: 1 })).error).toBeNull();
    expect(mock.calls[0]!.body).toBe(stream);
    expect(mock.calls[0]!.headers['x-upload-size']).toBe('1');
  });
  it('never attaches project credentials to scoped signed uploads and rejects another project/path', async () => {
    const mock = mockFetch(json({ path: 'file', size: 1 }));
    const files = createClient(URL_BASE, KEY, { fetch: mock.fetch }).storage.from('assets');
    const url = URL_BASE + '/storage/v1/signed/assets/file?token=scoped';
    expect(
      (await files.uploadToSignedUrl('file', url, new Blob(['x']), { contentType: 'text/plain' }))
        .error,
    ).toBeNull();
    expect(mock.calls[0]!.headers.apikey).toBeUndefined();
    expect(mock.calls[0]!.headers.authorization).toBeUndefined();
    expect((await files.uploadToSignedUrl('other', url, new Blob(['x']))).error?.code).toBe(
      'invalid_argument',
    );
    expect(
      (
        await files.uploadToSignedUrl(
          'file',
          url.replace(URL_BASE, 'https://attacker.example'),
          new Blob(['x']),
        )
      ).error?.code,
    ).toBe('invalid_argument');
    expect(mock.calls).toHaveLength(1);
  });
  it('reconciles resume state with the server and limits concurrent part requests', async () => {
    let active = 0,
      max = 0;
    const numbers: number[] = [];
    const mock = mockFetch((call) => {
      if (call.method === 'GET')
        return json({ uploadId: 'id', partSize: 5, parts: [{ partNumber: 1, etag: 'one' }] });
      return json({ path: 'file', size: 16 });
    });
    const fetcher: typeof fetch = async (input, init) => {
      if (init?.method !== 'PUT') return mock.fetch(String(input), init);
      active++;
      max = Math.max(max, active);
      numbers.push(Number(String(input).split('/').at(-1)));
      await new Promise((r) => setTimeout(r, 10));
      active--;
      return json({ etag: 'part' });
    };
    const files = createClient(URL_BASE, KEY, { fetch: fetcher }).storage.from('assets');
    const resume: StorageResume = {
      uploadId: 'id',
      path: 'file',
      size: 16,
      partSize: 5,
      parts: [],
    };
    let final: StorageResume | undefined;
    expect(
      (
        await files.upload('file', new Blob([new Uint8Array(16)]), {
          resume,
          concurrency: 2,
          onResume: (s) => (final = s),
        })
      ).error,
    ).toBeNull();
    expect(numbers.sort()).toEqual([2, 3, 4]);
    expect(max).toBe(2);
    expect(final?.parts).toHaveLength(4);
    expect(
      (await files.upload('wrong', new Blob([new Uint8Array(16)]), { resume })).error?.code,
    ).toBe('invalid_argument');
  });
  it('keeps a network-failed upload resumable and deletes only explicit caller aborts', async () => {
    const calls: string[] = [];
    const mock = async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push(init?.method ?? 'GET');
      if (String(input).endsWith('/start')) return json({ uploadId: 'id', partSize: 5, parts: [] });
      if (init?.method === 'PUT') throw new TypeError('drop');
      return json({ aborted: true });
    };
    const files = createClient(URL_BASE, KEY, { fetch: mock, retry: false }).storage.from('assets');
    let saved: StorageResume | undefined;
    expect(
      (
        await files.upload('file', new Blob([new Uint8Array(6)]), {
          multipartThreshold: 1,
          concurrency: 1,
          onResume: (s) => (saved = s),
        })
      ).error?.code,
    ).toBe('network_error');
    expect(saved?.uploadId).toBe('id');
    expect(calls).not.toContain('DELETE');
    const controller = new AbortController();
    const aborted = await files.upload('file', new Blob([new Uint8Array(6)]), {
      multipartThreshold: 1,
      signal: controller.signal,
      onResume: () => controller.abort(),
    });
    expect(aborted.error?.code).toBe('aborted');
    expect(calls).toContain('DELETE');
  });
});
