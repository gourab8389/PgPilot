import type { Readable, Writable } from 'node:stream';

/**
 * Splits Docker's multiplexed attach stream (8 byte header: stream type, 3 zero bytes, uint32
 * length) into stdout and stderr, with backpressure: when stdout is slow the socket is paused,
 * so a fast pg_dump cannot fill the agent's memory while an upload is slower.
 */
export function demuxDockerStream(
  source: Readable,
  stdout: Writable | null,
  onStderr: (chunk: Buffer) => void,
): void {
  let header = Buffer.alloc(0);
  let remaining = 0;
  let type = 0;

  source.on('data', (chunk: Buffer) => {
    let offset = 0;
    let paused = false;
    while (offset < chunk.length) {
      if (remaining === 0) {
        const need = 8 - header.length;
        const take = Math.min(need, chunk.length - offset);
        header = Buffer.concat([header, chunk.subarray(offset, offset + take)]);
        offset += take;
        if (header.length < 8) break;
        type = header.readUInt8(0);
        remaining = header.readUInt32BE(4);
        header = Buffer.alloc(0);
        continue;
      }
      const take = Math.min(remaining, chunk.length - offset);
      const part = chunk.subarray(offset, offset + take);
      offset += take;
      remaining -= take;
      if (type === 1 && stdout) {
        if (!stdout.write(part)) paused = true;
      } else if (type === 2) {
        onStderr(Buffer.from(part));
      }
    }
    if (paused && stdout) {
      source.pause();
      stdout.once('drain', () => source.resume());
    }
  });
  // The caller ends `stdout` once it knows the program exited cleanly: a dump that stops early
  // must not look complete.
  source.on('error', (error) => stdout?.destroy(error));
}
