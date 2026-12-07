// Runs the stack suite inside a page against the BUILT browser bundle (window.Spernix).
import { cases, type Env, type StackState, type T } from '../stack/suite';

const sockets: WebSocket[] = [];
class Tracked extends WebSocket {
  constructor(url: string) {
    super(url);
    sockets.push(this);
  }
}

const t: T = {
  equal(actual, expected, what) {
    const a = JSON.stringify(actual);
    const e = JSON.stringify(expected);
    if (a !== e) throw new Error(`${what ?? 'equal'}: expected ${e}, got ${a}`);
  },
  ok(value, what) {
    if (!value) throw new Error(`${what ?? 'ok'}: got ${JSON.stringify(value)}`);
  },
  match(actual, partial, what) {
    for (const [key, value] of Object.entries(partial)) {
      if (JSON.stringify(actual?.[key]) !== JSON.stringify(value)) {
        throw new Error(`${what ?? 'match'}: ${key} expected ${JSON.stringify(value)}, got ${JSON.stringify(actual?.[key])}`);
      }
    }
  },
  async eventually(check, ms = 5000, what = 'condition') {
    const end = Date.now() + ms;
    while (!check()) {
      if (Date.now() > end) throw new Error(`timed out waiting for: ${what}`);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  },
};

(window as any).__runSuite = async (stack: StackState) => {
  const Spernix = (window as any).Spernix;
  const env: Env = {
    createClient: Spernix.createClient,
    WebSocket: Tracked,
    dropSockets: () => {
      for (const socket of sockets.splice(0)) socket.close(4000, 'test drop');
    },
    stack,
  };
  const results: { name: string; ok: boolean; error?: string }[] = [];
  for (const testCase of cases) {
    try {
      await testCase.run(env, t);
      results.push({ name: testCase.name, ok: true });
    } catch (error) {
      results.push({ name: testCase.name, ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return results;
};
