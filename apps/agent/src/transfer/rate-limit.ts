import { Transform } from 'node:stream';
import { performance } from 'node:perf_hooks';

/** Pace average bytes with a bounded 10 ms burst; avoid one timer wakeup per COPY frame. */
export function transferThrottle(rate: number, onBytes?: (bytes: number) => void): Transform {
  if (!Number.isFinite(rate) || rate <= 0) throw new RangeError('Transfer rate must be positive');
  const started = performance.now();
  let bytes = 0;
  let timer: NodeJS.Timeout | undefined;
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      bytes += chunk.length;
      onBytes?.(chunk.length);
      const delay = (bytes / rate) * 1000 - (performance.now() - started);
      if (delay >= 10)
        timer = setTimeout(() => {
          timer = undefined;
          done(null, chunk);
        }, delay);
      else done(null, chunk);
    },
    flush(done) {
      const delay = (bytes / rate) * 1000 - (performance.now() - started);
      if (delay > 1)
        timer = setTimeout(() => {
          timer = undefined;
          done();
        }, delay);
      else done();
    },
    destroy(error, done) {
      clearTimeout(timer);
      done(error);
    },
  });
}
