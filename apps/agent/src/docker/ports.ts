import { createServer } from 'node:net';

export interface PortRange {
  start: number;
  end: number;
}

export function freePorts(range: PortRange, used: ReadonlySet<number>): number[] {
  const ports: number[] = [];
  for (let port = range.start; port <= range.end; port++) {
    if (!used.has(port)) ports.push(port);
  }
  return ports;
}

/**
 * Picks a random port from the range that no PG Pilot container has claimed. Random rather
 * than lowest-first, so two agents racing for a port rarely collide. Undefined when full.
 */
export function pickPort(
  range: PortRange,
  used: ReadonlySet<number>,
  random: () => number = Math.random,
): number | undefined {
  const candidates = freePorts(range, used);
  return candidates[Math.floor(random() * candidates.length)];
}

/** True when nothing on this host listens on host:port (other software may use the range too). */
export function isHostPortFree(port: number, host = '127.0.0.1'): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once('error', () => resolve(false));
    server.listen({ port, host, exclusive: true }, () => server.close(() => resolve(true)));
  });
}
