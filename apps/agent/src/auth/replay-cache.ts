import { AGENT_MAX_CLOCK_SKEW_SECONDS } from '@pg-pilot/types';

/** Upper bound on remembered signatures, so a flood of valid requests cannot exhaust memory. */
const MAX_ENTRIES = 100_000;

/**
 * Remembers signatures until their timestamp leaves the accepted window, so a captured
 * request cannot be sent again. In memory only: a restart forgets, but requests older than
 * the window are rejected by the timestamp check anyway.
 */
export class ReplayCache {
  private readonly expiries = new Map<string, number>();
  private lastPruneMs = 0;

  /** Returns false when the signature was already seen (a replay). */
  remember(signature: string, timestampSeconds: number, nowMs = Date.now()): boolean {
    this.prune(nowMs);
    if (this.expiries.has(signature)) return false;
    if (this.expiries.size >= MAX_ENTRIES) return false;
    this.expiries.set(signature, (timestampSeconds + AGENT_MAX_CLOCK_SKEW_SECONDS + 1) * 1000);
    return true;
  }

  get size(): number {
    return this.expiries.size;
  }

  private prune(nowMs: number): void {
    // Entries live at least a second, so scanning more often than that only costs time.
    if (nowMs - this.lastPruneMs < 1000 && this.expiries.size < MAX_ENTRIES) return;
    this.lastPruneMs = nowMs;
    for (const [signature, expiresAt] of this.expiries) {
      if (expiresAt <= nowMs) this.expiries.delete(signature);
    }
  }
}
