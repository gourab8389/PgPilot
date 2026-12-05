/** The S3 store and the encrypting upload path against the dev MinIO container. */
import { randomBytes } from 'node:crypto';
import { PassThrough, Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  createDecryptStream,
  createEncryptStream,
  createHashStream,
  ObjectStore,
  parseMasterKeys,
  TEMP_PREFIX,
} from '@pg-pilot/storage';

const store = new ObjectStore({
  endpoint: process.env.S3_ENDPOINT ?? 'http://localhost:9000',
  region: 'us-east-1',
  bucket: `spernix-test-${Date.now()}`,
  accessKey: process.env.S3_ACCESS_KEY ?? 'spernix',
  secretKey: process.env.S3_SECRET_KEY ?? 'spernix-dev-secret',
  forcePathStyle: true,
});
const masters = parseMasterKeys(randomBytes(32).toString('base64'));
const prefix = `backups/test-${Date.now()}`;

async function text(stream: Readable): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const part of stream) parts.push(part as Buffer);
  return Buffer.concat(parts);
}

describe('object storage (MinIO)', () => {
  beforeAll(async () => {
    await store.ensureBucket();
    await store.ensureBucket(); // idempotent
  });

  afterAll(async () => {
    for (const object of await store.list('')) await store.delete(object.key);
    store.destroy();
  });

  it('uploads through a temporary key and only the final key remains', async () => {
    const key = `${prefix}/a`;
    await store.put(key, Readable.from([Buffer.from('hello object')]));
    expect((await text(await store.get(key))).toString()).toBe('hello object');
    expect(await store.head(key)).toEqual({ size: 12 });
    expect(await store.list(TEMP_PREFIX)).toHaveLength(0);
  });

  it('leaves nothing behind when the stream fails halfway', async () => {
    const key = `${prefix}/broken`;
    const failing = new PassThrough();
    const result = store.put(key, failing);
    failing.write(randomBytes(1024));
    failing.destroy(new Error('connection lost'));
    await expect(result).rejects.toThrow();
    expect(await store.head(key)).toBeNull();
    expect(await store.list(TEMP_PREFIX)).toHaveLength(0);
  });

  it('stores ciphertext, reads it back, and checksums what was stored', async () => {
    const plain = randomBytes(5 * 1024 * 1024 + 11);
    const hash = createHashStream();
    const key = `${prefix}/enc`;
    await store.put(key, Readable.from([plain]).pipe(createEncryptStream(masters)).pipe(hash));
    const stored = await text(await store.get(key));
    expect(stored.includes(plain.subarray(1000, 1064))).toBe(false);
    expect(stored.length).toBe(hash.bytes());
    expect((await store.head(key))?.size).toBe(hash.bytes());

    const chunks: Buffer[] = [];
    await pipeline(
      await store.get(key),
      createDecryptStream(masters),
      new Writable({
        write(chunk: Buffer, _enc, cb) {
          chunks.push(chunk);
          cb();
        },
      }),
    );
    expect(Buffer.concat(chunks).equals(plain)).toBe(true);
  });

  it('sweeps abandoned temporary objects older than the limit', async () => {
    await store.put(`${TEMP_PREFIX}abandoned/one`, Readable.from([Buffer.from('x')]));
    expect(await store.sweepTemp(60 * 60_000)).toBe(0); // too young to remove
    expect(await store.list(TEMP_PREFIX)).toHaveLength(1);
    expect(await store.sweepTemp(-1000)).toBe(1);
    expect(await store.list(TEMP_PREFIX)).toHaveLength(0);
  });

  it('lists and deletes', async () => {
    const keys = (await store.list(prefix)).map((object) => object.key);
    expect(keys).toEqual(expect.arrayContaining([`${prefix}/a`, `${prefix}/enc`]));
    await store.delete(`${prefix}/a`);
    expect(await store.head(`${prefix}/a`)).toBeNull();
  });
});
