import { createHash, randomBytes } from 'node:crypto';
import { Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  CHUNK_BYTES,
  createDecryptStream,
  createEncryptStream,
  createHashStream,
  IntegrityError,
  parseMasterKeys,
  readKeyId,
  UnknownKeyError,
} from '@pg-pilot/storage';

const masters = parseMasterKeys(randomBytes(32).toString('base64'), 'v1');

async function collect(stream: Readable): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const part of stream) parts.push(part as Buffer);
  return Buffer.concat(parts);
}

async function encrypt(plain: Buffer): Promise<Buffer> {
  return collect(Readable.from([plain]).pipe(createEncryptStream(masters)));
}

async function decrypt(cipher: Buffer, keys = masters): Promise<Buffer> {
  const out: Buffer[] = [];
  await pipeline(
    Readable.from([cipher]),
    createDecryptStream(keys),
    new Writable({
      write(chunk: Buffer, _enc, cb) {
        out.push(chunk);
        cb();
      },
    }),
  );
  return Buffer.concat(out);
}

describe('envelope encryption', () => {
  it.each([
    0,
    1,
    100,
    CHUNK_BYTES - 1,
    CHUNK_BYTES,
    CHUNK_BYTES + 1,
    CHUNK_BYTES * 3,
    CHUNK_BYTES * 3 + 7,
  ])('round trips %i bytes', async (size) => {
    const plain = randomBytes(size);
    const cipher = await encrypt(plain);
    expect(cipher.length).toBeGreaterThan(size);
    expect((await decrypt(cipher)).equals(plain)).toBe(true);
  });

  it('round trips input delivered in awkward small pieces', async () => {
    const plain = randomBytes(CHUNK_BYTES * 2 + 123);
    const pieces: Buffer[] = [];
    for (let at = 0; at < plain.length; at += 7919) pieces.push(plain.subarray(at, at + 7919));
    const cipher = await collect(Readable.from(pieces).pipe(createEncryptStream(masters)));
    // And decrypt it from tiny reads too.
    const small: Buffer[] = [];
    for (let at = 0; at < cipher.length; at += 1000) small.push(cipher.subarray(at, at + 1000));
    const out: Buffer[] = [];
    await pipeline(
      Readable.from(small),
      createDecryptStream(masters),
      new Writable({
        write(chunk: Buffer, _enc, cb) {
          out.push(chunk);
          cb();
        },
      }),
    );
    expect(Buffer.concat(out).equals(plain)).toBe(true);
  });

  it('writes ciphertext: the plaintext never appears in the file, and every file has a new key', async () => {
    const plain = Buffer.from('PGDMP-secret-row-data '.repeat(1000));
    const a = await encrypt(plain);
    const b = await encrypt(plain);
    expect(a.includes('secret-row-data')).toBe(false);
    expect(a.subarray(0, 5).toString()).toBe('SPXE1');
    expect(a.equals(b)).toBe(false);
    expect(readKeyId(a)).toBe('v1');
  });

  it('detects a flipped byte anywhere in the file', async () => {
    const cipher = await encrypt(randomBytes(CHUNK_BYTES + 5000));
    // header (key id, wrapped key, nonce prefix), first frame head and body, second frame, tail
    for (const at of [3, 9, 20, 70, 76, 100, 5000, CHUNK_BYTES + 200, cipher.length - 3]) {
      const damaged = Buffer.from(cipher);
      damaged[at] = damaged[at]! ^ 0x01;
      await expect(decrypt(damaged)).rejects.toThrow();
    }
    const flipped = Buffer.from(cipher);
    flipped[5000] = flipped[5000]! ^ 0xff;
    await expect(decrypt(flipped)).rejects.toBeInstanceOf(IntegrityError);
  });

  it('rejects a wrong master key and an unknown key id', async () => {
    const cipher = await encrypt(Buffer.from('hello'));
    const other = parseMasterKeys(randomBytes(32).toString('base64'), 'v1');
    await expect(decrypt(cipher, other)).rejects.toBeInstanceOf(IntegrityError);
    const rotated = parseMasterKeys(randomBytes(32).toString('base64'), 'v2');
    await expect(decrypt(cipher, rotated)).rejects.toBeInstanceOf(UnknownKeyError);
  });

  it('detects truncation, trailing data, dropped and reordered frames', async () => {
    const plain = randomBytes(CHUNK_BYTES * 3 + 10);
    const cipher = await encrypt(plain);
    await expect(decrypt(cipher.subarray(0, cipher.length - 1))).rejects.toThrow();
    await expect(decrypt(cipher.subarray(0, cipher.length - 40))).rejects.toThrow();
    await expect(decrypt(Buffer.concat([cipher, Buffer.from([1, 2, 3])]))).rejects.toThrow();
    await expect(decrypt(cipher.subarray(0, 20))).rejects.toThrow(); // header cut off

    // Frames start after the header; find them and swap the first two.
    const headerLength = 5 + 1 + 2 + 2 + 60 + 4;
    const frameLength = 5 + CHUNK_BYTES + 16;
    const first = cipher.subarray(headerLength, headerLength + frameLength);
    const second = cipher.subarray(headerLength + frameLength, headerLength + 2 * frameLength);
    const swapped = Buffer.concat([
      cipher.subarray(0, headerLength),
      second,
      first,
      cipher.subarray(headerLength + 2 * frameLength),
    ]);
    await expect(decrypt(swapped)).rejects.toBeInstanceOf(IntegrityError);
    const dropped = Buffer.concat([
      cipher.subarray(0, headerLength),
      cipher.subarray(headerLength + frameLength),
    ]);
    await expect(decrypt(dropped)).rejects.toBeInstanceOf(IntegrityError);
  });

  it('refuses things that are not encrypted files', async () => {
    await expect(decrypt(Buffer.from('PGDMP plain dump'))).rejects.toBeInstanceOf(IntegrityError);
  });

  it('rejects a bad master key', () => {
    expect(() => parseMasterKeys('short')).toThrow(/32 bytes/);
    expect(() => parseMasterKeys(randomBytes(32).toString('base64'), 'bad id!')).toThrow();
  });

  it('hashes what flows through', async () => {
    const plain = randomBytes(300_000);
    const hash = createHashStream();
    await collect(Readable.from([plain]).pipe(hash));
    expect(hash.digest()).toBe(createHash('sha256').update(plain).digest('hex'));
    expect(hash.bytes()).toBe(plain.length);
  });

  it('streams far more data than it holds in memory', async () => {
    const total = 768 * 1024 * 1024; // 768 MiB, never held at once
    const block = randomBytes(CHUNK_BYTES);
    let sent = 0;
    const source = new Readable({
      read() {
        if (sent >= total) return this.push(null);
        sent += block.length;
        this.push(block);
      },
    });
    const plainHash = createHash('sha256');
    source.on('data', (chunk: Buffer) => plainHash.update(chunk));
    const cipherHash = createHashStream();
    const outHash = createHash('sha256');
    let peak = 0;
    const sampler = setInterval(() => (peak = Math.max(peak, process.memoryUsage().rss)), 50);
    const before = process.memoryUsage().rss;
    await pipeline(
      source,
      createEncryptStream(masters),
      cipherHash,
      createDecryptStream(masters),
      new Writable({
        write(chunk: Buffer, _enc, cb) {
          outHash.update(chunk);
          cb();
        },
      }),
    );
    clearInterval(sampler);
    expect(outHash.digest('hex')).toBe(plainHash.digest('hex'));
    expect(cipherHash.bytes()).toBeGreaterThan(total);
    // A few frames and buffers, nowhere near the 768 MiB that went through.
    expect(peak - before).toBeLessThan(160 * 1024 * 1024);
  }, 120_000);
});
