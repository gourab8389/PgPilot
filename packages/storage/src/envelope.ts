import { createCipheriv, createDecipheriv, createHash, randomBytes, type Hash } from 'node:crypto';
import { Transform, type TransformCallback } from 'node:stream';

/**
 * Envelope encryption for backups and exports, streaming.
 *
 *   file   = header || frame*
 *   header = "SPXE1" | keyIdLen(1) | keyId | wrappedKeyLen(2) | wrappedKey | noncePrefix(4)
 *   wrappedKey = nonce(12) | AES-256-GCM(masterKey, dataKey) | tag(16)      (AAD = header prefix)
 *   frame  = final(1) | ciphertextLen(4) | AES-256-GCM(dataKey) ciphertext | tag(16)
 *
 * Every file gets a fresh random 256-bit data key. The data key is wrapped with the master key
 * and stored in the header; it is never stored in the clear. Each frame has its own nonce
 * (noncePrefix + frame counter) and authenticates the counter and the `final` flag, so
 * reordering, dropping, truncating and flipping bytes are all detected.
 */
const MAGIC = Buffer.from('SPXE1');
export const CHUNK_BYTES = 1024 * 1024;
const TAG_BYTES = 16;
const MAX_FRAME_BYTES = CHUNK_BYTES + TAG_BYTES;

export class IntegrityError extends Error {
  constructor(message = 'The file is damaged or has been tampered with') {
    super(message);
    this.name = 'IntegrityError';
  }
}

export class UnknownKeyError extends Error {
  constructor(keyId: string) {
    super(`The encryption key "${keyId}" is not available`);
    this.name = 'UnknownKeyError';
  }
}

export interface MasterKeys {
  /** Id written into new files. */
  currentId: string;
  /** Every key that may be needed to read existing files. */
  keys: ReadonlyMap<string, Buffer>;
}

/** BACKUP_MASTER_KEY is base64 of exactly 32 bytes; the id lets keys be rotated later. */
export function parseMasterKeys(base64Key: string, keyId = 'v1'): MasterKeys {
  const key = Buffer.from(base64Key, 'base64');
  if (key.length !== 32) throw new Error('BACKUP_MASTER_KEY must be 32 bytes, base64 encoded');
  if (!/^[A-Za-z0-9._-]{1,32}$/.test(keyId)) throw new Error('Invalid master key id');
  return { currentId: keyId, keys: new Map([[keyId, key]]) };
}

function nonceFor(prefix: Buffer, counter: number): Buffer {
  const nonce = Buffer.alloc(12);
  prefix.copy(nonce, 0);
  nonce.writeBigUInt64BE(BigInt(counter), 4);
  return nonce;
}

function frameAad(header: Buffer, counter: number, final: boolean): Buffer {
  const aad = Buffer.alloc(header.length + 9);
  header.copy(aad, 0);
  aad.writeBigUInt64BE(BigInt(counter), header.length);
  aad.writeUInt8(final ? 1 : 0, header.length + 8);
  return aad;
}

export interface EncryptResult {
  keyId: string;
}

/** Encrypts a byte stream in 1 MiB frames. Memory use is one frame, however large the input. */
export function createEncryptStream(masters: MasterKeys): Transform & EncryptResult {
  const masterKey = masters.keys.get(masters.currentId);
  if (!masterKey) throw new UnknownKeyError(masters.currentId);
  const dataKey = randomBytes(32);
  const noncePrefix = randomBytes(4);

  const wrapNonce = randomBytes(12);
  const keyId = Buffer.from(masters.currentId);
  const prefix = Buffer.concat([MAGIC, Buffer.from([keyId.length]), keyId]);
  const wrapCipher = createCipheriv('aes-256-gcm', masterKey, wrapNonce);
  wrapCipher.setAAD(prefix);
  const wrapped = Buffer.concat([
    wrapNonce,
    wrapCipher.update(dataKey),
    wrapCipher.final(),
    wrapCipher.getAuthTag(),
  ]);
  const wrappedLength = Buffer.alloc(2);
  wrappedLength.writeUInt16BE(wrapped.length);
  const header = Buffer.concat([prefix, wrappedLength, wrapped, noncePrefix]);

  let pending: Buffer[] = [];
  let pendingBytes = 0;
  let counter = 0;
  let headerSent = false;

  const frame = (plain: Buffer, final: boolean): Buffer => {
    const cipher = createCipheriv('aes-256-gcm', dataKey, nonceFor(noncePrefix, counter));
    cipher.setAAD(frameAad(header, counter, final));
    const body = Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
    counter++;
    const head = Buffer.alloc(5);
    head.writeUInt8(final ? 1 : 0, 0);
    head.writeUInt32BE(body.length, 1);
    return Buffer.concat([head, body]);
  };

  const take = (bytes: number): Buffer => {
    const all = pending.length === 1 ? pending[0]! : Buffer.concat(pending);
    pending = all.length > bytes ? [all.subarray(bytes)] : [];
    pendingBytes = all.length - Math.min(bytes, all.length);
    return all.subarray(0, bytes);
  };

  const stream = new Transform({
    transform(chunk: Buffer, _enc, callback: TransformCallback) {
      if (!headerSent) {
        headerSent = true;
        this.push(header);
      }
      pending.push(chunk);
      pendingBytes += chunk.length;
      // Keep at least one byte back, so the last frame is always marked final.
      while (pendingBytes > CHUNK_BYTES) this.push(frame(take(CHUNK_BYTES), false));
      callback();
    },
    flush(callback: TransformCallback) {
      if (!headerSent) this.push(header);
      this.push(frame(take(pendingBytes), true));
      callback();
    },
  }) as Transform & EncryptResult;
  stream.keyId = masters.currentId;
  return stream;
}

/** Decrypts a stream made by createEncryptStream. Throws IntegrityError on any damage. */
export function createDecryptStream(masters: MasterKeys): Transform {
  let buffer: Buffer = Buffer.alloc(0);
  let header: Buffer | null = null;
  let dataKey: Buffer | null = null;
  let noncePrefix: Buffer | null = null;
  let counter = 0;
  let finished = false;

  const parseHeader = (): boolean => {
    if (buffer.length < MAGIC.length + 1) return false;
    if (!buffer.subarray(0, MAGIC.length).equals(MAGIC))
      throw new IntegrityError('Not an encrypted PG Pilot file');
    const idLength = buffer.readUInt8(MAGIC.length);
    const wrappedAt = MAGIC.length + 1 + idLength;
    if (buffer.length < wrappedAt + 2) return false;
    const wrappedLength = buffer.readUInt16BE(wrappedAt);
    const total = wrappedAt + 2 + wrappedLength + 4;
    if (buffer.length < total) return false;
    const prefix = buffer.subarray(0, wrappedAt);
    const keyId = buffer.subarray(MAGIC.length + 1, wrappedAt).toString();
    const masterKey = masters.keys.get(keyId);
    if (!masterKey) throw new UnknownKeyError(keyId);
    const wrapped = buffer.subarray(wrappedAt + 2, wrappedAt + 2 + wrappedLength);
    try {
      const unwrap = createDecipheriv('aes-256-gcm', masterKey, wrapped.subarray(0, 12));
      unwrap.setAAD(prefix);
      unwrap.setAuthTag(wrapped.subarray(wrapped.length - TAG_BYTES));
      dataKey = Buffer.concat([
        unwrap.update(wrapped.subarray(12, wrapped.length - TAG_BYTES)),
        unwrap.final(),
      ]);
    } catch {
      throw new IntegrityError('The encryption key does not match this file');
    }
    header = Buffer.from(buffer.subarray(0, total));
    noncePrefix = Buffer.from(buffer.subarray(total - 4, total));
    buffer = buffer.subarray(total);
    return true;
  };

  return new Transform({
    transform(chunk: Buffer, _enc, callback: TransformCallback) {
      try {
        if (finished && chunk.length > 0)
          throw new IntegrityError('Unexpected data after the end of the file');
        buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk]);
        if (!header && !parseHeader()) return callback();
        for (;;) {
          if (buffer.length < 5) break;
          const final = buffer.readUInt8(0) === 1;
          const length = buffer.readUInt32BE(1);
          if (length < TAG_BYTES || length > MAX_FRAME_BYTES) throw new IntegrityError();
          if (buffer.length < 5 + length) break;
          if (finished) throw new IntegrityError('Unexpected data after the end of the file');
          const body = buffer.subarray(5, 5 + length);
          try {
            const decipher = createDecipheriv(
              'aes-256-gcm',
              dataKey!,
              nonceFor(noncePrefix!, counter),
            );
            decipher.setAAD(frameAad(header!, counter, final));
            decipher.setAuthTag(body.subarray(length - TAG_BYTES));
            this.push(
              Buffer.concat([
                decipher.update(body.subarray(0, length - TAG_BYTES)),
                decipher.final(),
              ]),
            );
          } catch {
            throw new IntegrityError();
          }
          counter++;
          buffer = buffer.subarray(5 + length);
          if (final) finished = true;
        }
        callback();
      } catch (error) {
        callback(error as Error);
      }
    },
    flush(callback: TransformCallback) {
      if (!finished || buffer.length > 0) {
        return callback(new IntegrityError('The file is incomplete'));
      }
      callback();
    },
  });
}

/** Pass-through that computes the SHA-256 of everything flowing through. */
export function createHashStream(): Transform & { digest(): string; bytes(): number } {
  const hash: Hash = createHash('sha256');
  let total = 0;
  let digest: string | null = null;
  const stream = new Transform({
    transform(chunk: Buffer, _enc, callback) {
      hash.update(chunk);
      total += chunk.length;
      callback(null, chunk);
    },
  }) as Transform & { digest(): string; bytes(): number };
  stream.digest = () => (digest ??= hash.digest('hex'));
  stream.bytes = () => total;
  return stream;
}

/** The key id stored in a file header (for the database record), without the secret parts. */
export function readKeyId(header: Buffer): string {
  if (!header.subarray(0, MAGIC.length).equals(MAGIC))
    throw new IntegrityError('Not an encrypted PG Pilot file');
  const length = header.readUInt8(MAGIC.length);
  return header.subarray(MAGIC.length + 1, MAGIC.length + 1 + length).toString();
}
