// Runs the stack suite (needs infra, API, agent and gateway running; see the README) in Node.
//   node scripts/run-stack.mjs                run with the current Node
//   NODE_BIN=/path/to/node20 node scripts/run-stack.mjs
import { spawnSync } from 'node:child_process';
import { build } from 'esbuild';

if (process.env.RUN_STACK_TESTS !== '1') {
  console.error('Set RUN_STACK_TESTS=1 (these tests create a real project on the running stack).');
  process.exit(2);
}
const entry = process.argv[2] ?? 'test/stack/node-main.ts';
await build({
  entryPoints: [entry],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  outfile: '.stack-build/node-main.mjs',
  external: ['ws'],
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  logLevel: 'warning',
});
const result = spawnSync(process.env.NODE_BIN ?? process.execPath, ['.stack-build/node-main.mjs'], { stdio: 'inherit' });
process.exit(result.status ?? 1);
