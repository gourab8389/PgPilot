import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);
const esm = await import('@pg-pilot/js');
const cjs = require('@pg-pilot/js');
assert.equal(typeof esm.createClient, 'function');
assert.equal(typeof cjs.createClient, 'function');
assert.equal(esm.VERSION, cjs.VERSION);
for (const entry of ['postgrest', 'realtime', 'storage', 'gen-types']) {
  assert.deepEqual(
    Object.keys(await import(`@pg-pilot/js/${entry}`)).sort(),
    Object.keys(require(`@pg-pilot/js/${entry}`)).sort(),
  );
}
const result = await build({
  stdin: {
    contents:
      "import { createDataClient } from '@pg-pilot/js/postgrest'; globalThis.makeClient = createDataClient;",
    resolveDir: process.cwd(),
  },
  bundle: true,
  platform: 'browser',
  format: 'iife',
  write: false,
  minify: true,
});
assert.ok(result.outputFiles[0].contents.length > 0);
assert.ok(!result.outputFiles[0].text.includes('heartbeat timeout'));
console.log(
  `Node ${process.version}: ESM, CJS, all subpaths and esbuild browser bundle pass (${result.outputFiles[0].contents.length} bytes, REST only)`,
);
