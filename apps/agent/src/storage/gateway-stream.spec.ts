import { Readable } from 'node:stream';
import { encodeAgentStream, decodeAgentStream } from '@pg-pilot/types/agent-signing';
import { validStoragePath } from '@pg-pilot/types';

const secret = 'unit-test-stream-secret'.repeat(3);
const signature = 'f'.repeat(64);
const collect = async (stream: AsyncIterable<Uint8Array>) => {
  const out = []; for await (const chunk of stream) out.push(Buffer.from(chunk)); return Buffer.concat(out);
};
it('streams authenticated frames through arbitrary transport chunk boundaries', async () => {
  const bytes = Buffer.alloc(200000, 7);
  const wire = await collect(encodeAgentStream(Readable.from([bytes]), secret, signature));
  const chunks = Array.from({ length: Math.ceil(wire.length / 37) }, (_, i) => wire.subarray(i * 37, i * 37 + 37));
  expect(await collect(decodeAgentStream(Readable.from(chunks), secret, signature, bytes.length))).toEqual(bytes);
});
it('refuses tampering, wrong length, wrong request binding and truncation', async () => {
  const wire = await collect(encodeAgentStream(Readable.from([Buffer.from('private contents')]), secret, signature));
  const changed = Buffer.from(wire); changed[40] = changed[40]! ^ 1;
  for (const [bytes, binding, size] of [[changed, signature, 16], [wire, 'a'.repeat(64), 16], [wire.subarray(0, -1), signature, 16], [wire, signature, 3]] as const) {
    await expect(collect(decodeAgentStream(Readable.from([bytes]), secret, binding, size))).rejects.toThrow();
  }
});
it.each(['../other', 'a/../../b', '/bucket/file', 'a\\b', 'a/%2f/b', '%252foutside', 'a/\u2215/b', 'a/\uff0f/b', 'a/\u0000b', 'x'.repeat(1025)])('rejects crafted path %s', (path) => {
  expect(validStoragePath(path)).toBe(false);
});
it('accepts ordinary Unicode and reserved filename characters without treating them as paths', () => {
  expect(validStoragePath('photos/日本語 hello & #?.png')).toBe(true);
});
