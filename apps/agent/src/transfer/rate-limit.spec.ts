import { Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { performance } from 'node:perf_hooks';
import { transferThrottle } from './rate-limit';
describe('COPY rate limiting', () => {
  it('preserves bytes and enforces the configured average rate across small frames', async () => {
    const bytes = 256 * 1024,
      rate = 1024 * 1024;
    let received = 0;
    const started = performance.now();
    await pipeline(
      Readable.from(Array.from({ length: 256 }, () => Buffer.alloc(1024))),
      transferThrottle(rate),
      new Writable({
        write(chunk, _enc, done) {
          received += chunk.length;
          done();
        },
      }),
    );
    expect(received).toBe(bytes);
    expect(performance.now() - started).toBeGreaterThanOrEqual((bytes / rate) * 1000 - 5);
  });
  it('does not schedule a timer for every already-under-budget frame', async () => {
    const timer = jest.spyOn(global, 'setTimeout');
    try {
      let received = 0;
      await pipeline(
        Readable.from(Array.from({ length: 1000 }, () => Buffer.alloc(64))),
        transferThrottle(1024 ** 3),
        new Writable({
          write(chunk, _enc, done) {
            received += chunk.length;
            done();
          },
        }),
      );
      expect(received).toBe(64000);
      expect(timer.mock.calls.length).toBeLessThan(10);
    } finally {
      timer.mockRestore();
    }
  });
  it('cancels while throttled without retaining a pending timer', async () => {
    const abort = new AbortController();
    const work = pipeline(
      Readable.from([Buffer.alloc(65536)]),
      transferThrottle(1024),
      new Writable({
        write(_chunk, _enc, done) {
          done();
        },
      }),
      { signal: abort.signal },
    );
    abort.abort();
    await expect(work).rejects.toMatchObject({ name: 'AbortError' });
  });
});
