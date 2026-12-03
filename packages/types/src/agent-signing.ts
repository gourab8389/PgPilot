/**
 * Node-only HMAC helpers for the agent protocol (import from `@pg-pilot/types/agent-signing`).
 * Kept out of the main entry point so browser bundles never pull in node:crypto.
 */
import { createHash, createHmac, pbkdf2Sync, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  AGENT_MAX_CLOCK_SKEW_SECONDS,
  AGENT_NONCE_HEADER,
  AGENT_NONCE_PATTERN,
  AGENT_SIGNATURE_HEADER,
  AGENT_TIMESTAMP_HEADER,
  agentSigningPayload,
  type PoolerRoute,
} from './agent-protocol.js';

export interface AgentRequestParts {
  method: string;
  /** Path including the query string, exactly as sent (e.g. /v1/instances/abc). */
  path: string;
  /** Raw request body; empty for requests without one. */
  body: string | Buffer;
}

const FRAME_BYTES = 64 * 1024;
const frameKey = (secret: string, signature: string) => createHmac('sha256', secret).update(`storage-stream-v1:${signature}`).digest();
const frameMac = (key: Buffer, sequence: number, data: Buffer) => {
  const counter = Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(sequence));
  return createHmac('sha256', key).update(counter).update(data).digest();
};

/** Bounded-memory authenticated framing for the gateway → agent streaming channel. */
export async function* encodeAgentStream(source: AsyncIterable<Uint8Array>, secret: string, signature: string) {
  const key = frameKey(secret, signature); let sequence = 0;
  for await (const value of source) {
    const bytes = Buffer.from(value);
    for (let offset = 0; offset < bytes.length; offset += FRAME_BYTES) {
      const data = bytes.subarray(offset, offset + FRAME_BYTES);
      const size = Buffer.alloc(4); size.writeUInt32BE(data.length);
      yield Buffer.concat([size, frameMac(key, sequence++, data), data]);
    }
  }
  yield Buffer.concat([Buffer.alloc(4), frameMac(key, sequence, Buffer.alloc(0))]);
}

export async function* decodeAgentStream(source: AsyncIterable<Uint8Array>, secret: string, signature: string, expectedBytes: number) {
  const key = frameKey(secret, signature); let sequence = 0; let seen = 0;
  let buffer: Buffer = Buffer.alloc(0); let terminal = false; let pending: Buffer | undefined;
  for await (const chunk of source) {
    if (terminal) throw new Error('Trailing stream data');
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 36) {
      const size = buffer.readUInt32BE();
      if (size > FRAME_BYTES) throw new Error('Invalid stream frame');
      if (buffer.length < size + 36) break;
      const data = buffer.subarray(36, 36 + size);
      if (!timingSafeEqual(buffer.subarray(4, 36), frameMac(key, sequence++, data))) throw new Error('Invalid stream authentication');
      buffer = buffer.subarray(36 + size);
      if (size === 0) { terminal = true; if (buffer.length) throw new Error('Trailing stream data'); break; }
      seen += size;
      if (seen > expectedBytes) throw new Error('Upload exceeds declared size');
      if (pending) yield pending;
      pending = data;
    }
  }
  if (!terminal || buffer.length || seen !== expectedBytes) throw new Error('Incomplete storage stream');
  if (pending) yield pending;
}

export type AgentSignatureCheck = 'ok' | 'missing' | 'malformed' | 'expired' | 'invalid';

function sign(
  secret: string,
  parts: AgentRequestParts,
  timestamp: string,
  nonce?: string,
): string {
  const bodyHash = createHash('sha256').update(parts.body).digest('hex');
  return createHmac('sha256', secret)
    .update(agentSigningPayload(parts.method, parts.path, timestamp, bodyHash, nonce))
    .digest('hex');
}

/** Headers to send with a request to the agent. */
export function signAgentRequest(
  secret: string,
  parts: AgentRequestParts,
  nowMs = Date.now(),
): Record<string, string> {
  const timestamp = String(Math.floor(nowMs / 1000));
  const nonce = randomBytes(12).toString('base64url');
  return {
    [AGENT_TIMESTAMP_HEADER]: timestamp,
    [AGENT_NONCE_HEADER]: nonce,
    [AGENT_SIGNATURE_HEADER]: sign(secret, parts, timestamp, nonce),
  };
}

/** Checks the timestamp window and the signature (constant-time). Replays are the caller's job. */
export function verifyAgentSignature(
  secret: string,
  parts: AgentRequestParts,
  timestamp: string | undefined,
  signature: string | undefined,
  nowMs = Date.now(),
  nonce?: string,
): AgentSignatureCheck {
  if (!timestamp || !signature) return 'missing';
  if (!/^\d{1,12}$/.test(timestamp) || !/^[a-f0-9]{64}$/.test(signature)) return 'malformed';
  if (Math.abs(nowMs / 1000 - Number(timestamp)) > AGENT_MAX_CLOCK_SKEW_SECONDS) return 'expired';

  if (nonce !== undefined && !AGENT_NONCE_PATTERN.test(nonce)) return 'malformed';
  const expected = Buffer.from(sign(secret, parts, timestamp, nonce), 'hex');
  return timingSafeEqual(expected, Buffer.from(signature, 'hex')) ? 'ok' : 'invalid';
}

/**
 * SCRAM-SHA-256 verifier in the format Postgres stores in pg_authid (RFC 5802/7677).
 * The salt is derived from the role and password, so the API, the agent and PgBouncer all
 * compute the identical verifier: PgBouncer's SCRAM pass-through requires its userlist entry
 * to match the server's. Passwords are random base64url, so SASLprep leaves them unchanged.
 */
export function scramSha256Verifier(roleName: string, password: string, iterations = 4096) {
  const salt = createHmac('sha256', password)
    .update(`spernix-scram-salt:${roleName}`)
    .digest()
    .subarray(0, 16);
  const salted = pbkdf2Sync(password, salt, iterations, 32, 'sha256');
  const clientKey = createHmac('sha256', salted).update('Client Key').digest();
  const storedKey = createHash('sha256').update(clientKey).digest();
  const serverKey = createHmac('sha256', salted).update('Server Key').digest();
  return `SCRAM-SHA-256$${iterations}:${salt.toString('base64')}$${storedKey.toString('base64')}:${serverKey.toString('base64')}`;
}

/** Canonical hash of a desired pooler route list (order- and key-order-independent). */
export function poolerRoutesHash(routes: PoolerRoute[]): string {
  const canonical = [...routes]
    .sort((a, b) => a.databaseName.localeCompare(b.databaseName))
    .map((r) => ({
      databaseName: r.databaseName,
      roleName: r.roleName,
      scramVerifier: r.scramVerifier,
      backendHost: r.backendHost,
      backendPort: r.backendPort,
      maxConnections: r.maxConnections,
    }));
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}
