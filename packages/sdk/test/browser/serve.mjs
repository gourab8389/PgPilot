// A tiny static server for the browser test: the page, the built bundle and the suite.
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';

await build({
  entryPoints: ['test/browser/browser-main.ts'],
  bundle: true,
  format: 'iife',
  platform: 'browser',
  outfile: '.stack-build/browser-suite.js',
  logLevel: 'warning',
});
const files = {
  '/': ['test/browser/page.html', 'text/html'],
  '/spernix.min.js': ['dist/browser/spernix.min.js', 'text/javascript'],
  '/suite.js': ['.stack-build/browser-suite.js', 'text/javascript'],
};
const port = Number(process.env.BROWSER_TEST_PORT ?? 4310);
createServer((req, res) => {
  const entry = files[(req.url ?? '/').split('?')[0]];
  if (!entry) return void res.writeHead(404).end();
  res.writeHead(200, { 'content-type': entry[1], 'cache-control': 'no-store' }).end(readFileSync(entry[0]));
}).listen(port, '127.0.0.1', () => console.log(`browser test server on ${port}`));
