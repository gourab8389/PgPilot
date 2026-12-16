import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url),
  React = require('react'),
  { ImageResponse } = require('next/og');
const data = JSON.parse(readFileSync('src/lib/docs/generated.json', 'utf8'));
const dir = resolve('public/docs-og');
mkdirSync(dir, { recursive: true });
let cache = {};
try {
  const previous = JSON.parse(readFileSync(resolve(dir, '.manifest.json'), 'utf8'));
  cache = Array.isArray(previous) ? Object.fromEntries(previous) : previous;
} catch {
  /* Optional cache/storage may be unavailable. */
}
for (const page of data.pages) {
  const key =
    'sha256:' +
    createHash('sha256')
      .update('docs-og-v2' + page.title + page.description + page.section)
      .digest('hex');
  const file = resolve(dir, (page.slug || 'index') + '.png');
  if (cache[page.slug] === key && existsSync(file)) continue;
  const el = React.createElement(
    'div',
    {
      style: {
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        padding: '64px 72px',
        background: '#0b0b10',
        color: '#f5f5fa',
        fontFamily: 'sans-serif',
      },
    },
    React.createElement(
      'div',
      {
        style: { display: 'flex', justifyContent: 'space-between', fontSize: 26, color: '#b8afff' },
      },
      'PG Pilot / Documentation',
      '0.1 beta',
    ),
    React.createElement(
      'div',
      { style: { display: 'flex', flexDirection: 'column', gap: 20 } },
      React.createElement('div', { style: { fontSize: 22, color: '#a29bb8' } }, page.section),
      React.createElement(
        'div',
        { style: { fontSize: 58, lineHeight: 1.15, fontWeight: 700, letterSpacing: '-2px' } },
        page.title,
      ),
      React.createElement(
        'div',
        { style: { fontSize: 25, lineHeight: 1.45, color: '#c4c0d2' } },
        page.description,
      ),
    ),
    React.createElement(
      'div',
      { style: { fontSize: 20, color: '#a29bb8' } },
      'PG Pilot',
    ),
  );
  const response = new ImageResponse(el, { width: 1200, height: 630 });
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, Buffer.from(await response.arrayBuffer()));
  cache[page.slug] = key;
}
writeFileSync(resolve(dir, '.manifest.json'), JSON.stringify(cache));
console.log(`Open Graph: ${data.pages.length} build-time PNG images ready.`);
