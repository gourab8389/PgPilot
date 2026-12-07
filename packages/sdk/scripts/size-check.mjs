// Bundle size budget: core (the REST entry point) must stay under 15 KB gzipped.
import { gzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';

const BUDGET_CORE_GZIP = 15 * 1024;
const rows = [];
for (const [label, entry] of [
  ['core (@pg-pilot/js/postgrest)', 'postgrest'],
  ['realtime (@pg-pilot/js/realtime)', 'realtime'],
  ['storage (@pg-pilot/js/storage)', 'storage'],
  ['everything (@pg-pilot/js)', 'index'],
]) {
  const raw = await build({ entryPoints: [`src/${entry}.ts`], bundle: true, write: false, format: 'esm', platform: 'neutral', target: 'es2022' });
  const min = await build({ entryPoints: [`src/${entry}.ts`], bundle: true, write: false, format: 'esm', platform: 'neutral', target: 'es2022', minify: true });
  const rawBytes = raw.outputFiles[0].contents.length;
  const minBytes = min.outputFiles[0].contents.length;
  const gz = gzipSync(min.outputFiles[0].contents, { level: 9 }).length;
  rows.push({ label, raw: rawBytes, min: minBytes, gzip: gz });
}
const kb = (n) => `${(n / 1024).toFixed(2)} KB`;
console.log('entry'.padEnd(34), 'raw'.padStart(10), 'minified'.padStart(10), 'gzipped'.padStart(10));
for (const r of rows) console.log(r.label.padEnd(34), kb(r.raw).padStart(10), kb(r.min).padStart(10), kb(r.gzip).padStart(10));
const browser = readFileSync('dist/browser/spernix.min.js');
console.log('browser IIFE (spernix.min.js)'.padEnd(34), ''.padStart(10), kb(browser.length).padStart(10), kb(gzipSync(browser, { level: 9 }).length).padStart(10));
const core = rows[0];
if (core.gzip > BUDGET_CORE_GZIP) {
  console.error(`core is ${kb(core.gzip)} gzipped, over the ${kb(BUDGET_CORE_GZIP)} budget`);
  process.exit(1);
}

for(const [entry,budget] of [['storage',8*1024],['everything',15*1024]]) {
  const row=rows.find(r=>r.label.startsWith(entry));
  if(row.gzip>=budget){console.error(`${entry} exceeds ${budget} bytes gzip`);process.exitCode=1;}
}
