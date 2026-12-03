import { ReplayCache } from './replay-cache';

describe('ReplayCache', () => {
  it('accepts a signature once and rejects it again inside the window', () => {
    const cache = new ReplayCache();
    const now = 1_800_000_000_000;
    const ts = now / 1000;

    expect(cache.remember('a', ts, now)).toBe(true);
    expect(cache.remember('a', ts, now + 30_000)).toBe(false);
    expect(cache.remember('b', ts, now)).toBe(true);
  });

  it('forgets signatures once their timestamp has left the window', () => {
    const cache = new ReplayCache();
    const now = 1_800_000_000_000;

    cache.remember('a', now / 1000, now);
    expect(cache.remember('b', now / 1000, now + 120_000)).toBe(true);
    expect(cache.size).toBe(1);
  });

  it('stays bounded under a flood of 100k signatures, then empties as entries expire', () => {
    const cache = new ReplayCache();
    const now = 1_800_000_000_000;
    const ts = now / 1000;
    const gc = (globalThis as { gc?: () => void }).gc;
    gc?.();
    const before = process.memoryUsage().heapUsed;

    let accepted = 0;
    const started = Date.now();
    for (let i = 0; i < 100_000; i++) {
      if (cache.remember(`sig-${i.toString(16).padStart(64, '0')}`, ts, now)) accepted++;
    }
    const elapsed = Date.now() - started;
    expect(accepted).toBe(100_000);
    // Beyond the cap a new signature is refused instead of growing the map.
    expect(cache.remember('one-too-many', ts, now)).toBe(false);
    expect(cache.size).toBe(100_000);
    const during = process.memoryUsage().heapUsed;

    // A minute later everything has left the accepted window and the map empties.
    expect(cache.remember('fresh', ts + 120, now + 120_000)).toBe(true);
    expect(cache.size).toBe(1);
    gc?.();
    const after = process.memoryUsage().heapUsed;
    console.log(
      `replay cache flood: 100000 signatures in ${elapsed} ms; heap before ${(before / 1048576).toFixed(1)} MB, with 100k entries ${(during / 1048576).toFixed(1)} MB, after expiry ${(after / 1048576).toFixed(1)} MB`,
    );
    expect(after - before).toBeLessThan(20 * 1048576);
  });
});
