// Runs the stack suite in Node against the BUILT package (dist/esm). Bundled by scripts/run-stack.mjs.
import { WebSocket as NodeWebSocket } from 'ws';
import { createClient } from '@pg-pilot/js';
import { fetchOpenApi, generateTypes } from '@pg-pilot/js/gen-types';
import { provision } from './provision';
import { cases, type Env, type T } from './suite';

const sockets: any[] = [];
class Tracked extends NodeWebSocket {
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

const { state, cleanup } = await provision();
const env: Env = {
  createClient: createClient as any,
  WebSocket: Tracked,
  dropSockets: () => {
    for (const socket of sockets.splice(0)) socket.terminate();
  },
  stack: state,
};

let failed = 0;
console.log(`node ${process.version} against ${state.gatewayUrl}`);
const only = process.env.ONLY;
for (const testCase of cases.filter((c) => !only || c.name.includes(only))) {
  const started = Date.now();
  try {
    await testCase.run(env, t);
    console.log(`  ok   ${testCase.name} (${Date.now() - started} ms)`);
  } catch (error) {
    failed += 1;
    console.log(`  FAIL ${testCase.name}: ${error instanceof Error ? error.message : String(error)}`);
  }
}
// Type generation reads the same project through the gateway.
try {
  const spec = await fetchOpenApi(state.gatewayUrl, state.serviceKey);
  const text = generateTypes(spec);
  if (!/posts: \{/.test(text) || !/add_numbers: \{/.test(text) || !/title: string;/.test(text)) throw new Error('generated types miss posts or add_numbers');
  console.log('  ok   gen-types writes a Database type for this project');
} catch (error) {
  failed += 1;
  console.log(`  FAIL gen-types: ${error instanceof Error ? error.message : String(error)}`);
}
await cleanup();
console.log(failed === 0 ? `all ${cases.length + 1} passed` : `${failed} FAILED`);
process.exit(failed === 0 ? 0 : 1);
