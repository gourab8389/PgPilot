import { createHmac, timingSafeEqual } from 'node:crypto';

export type DownloadKind = 'backup' | 'export';

export interface DownloadClaims {
  kind: DownloadKind;
  id: string;
  userId: string;
  /** Unix seconds. */
  exp: number;
}

/**
 * Short-lived signed download links: the token carries what may be downloaded and until when,
 * signed with a key derived from the master key. Storage credentials never leave the API; the
 * API itself streams the (decrypted) file.
 */
export class DownloadTokens {
  private readonly key: Buffer;

  constructor(masterKey: Buffer) {
    this.key = createHmac('sha256', masterKey).update('spernix-download-link-v1').digest();
  }

  sign(claims: DownloadClaims): string {
    const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
    return `${payload}.${this.signature(payload)}`;
  }

  /** The claims of a valid, unexpired token; null otherwise. */
  verify(token: string, now: number = Date.now()): DownloadClaims | null {
    const [payload, signature, extra] = token.split('.');
    if (!payload || !signature || extra !== undefined) return null;
    const expected = Buffer.from(this.signature(payload));
    const given = Buffer.from(signature);
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
    try {
      const claims = JSON.parse(Buffer.from(payload, 'base64url').toString()) as DownloadClaims;
      if (
        (claims.kind !== 'backup' && claims.kind !== 'export') ||
        typeof claims.id !== 'string' ||
        typeof claims.userId !== 'string' ||
        typeof claims.exp !== 'number' ||
        claims.exp * 1000 <= now
      ) {
        return null;
      }
      return claims;
    } catch {
      return null;
    }
  }

  private signature(payload: string): string {
    return createHmac('sha256', this.key).update(payload).digest('base64url');
  }
}
