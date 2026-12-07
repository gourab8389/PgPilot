// ESM + CJS per entry point (one file each, bundled), a browser IIFE, and declarations from tsc.
import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { build } from 'esbuild';

const entries = ['index', 'postgrest', 'realtime', 'storage', 'gen-types'];
rmSync('dist', { recursive: true, force: true });

const common = { bundle: true, platform: 'neutral', target: 'es2022', sourcemap: true, logLevel: 'warning' };
await build({ ...common, entryPoints: entries.map((e) => `src/${e}.ts`), format: 'esm', outdir: 'dist/esm', outExtension: { '.js': '.js' } });
await build({ ...common, entryPoints: entries.map((e) => `src/${e}.ts`), format: 'cjs', outdir: 'dist/cjs', outExtension: { '.js': '.cjs' } });
// For <script> tags and the browser test: window.Spernix
await build({ ...common, entryPoints: ['src/index.ts'], format: 'iife', globalName: 'Spernix', minify: true, outfile: 'dist/browser/spernix.min.js', platform: 'browser' });

execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.json'], { stdio: 'inherit' });
console.log('built', entries.join(', '));
