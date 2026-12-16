import { chromium } from '@playwright/test';
import lighthouse from 'lighthouse';
import desktopConfig from 'lighthouse/core/config/lr-desktop-config.js';
import { launch } from 'chrome-launcher';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
const mobile = process.argv.includes('--mobile');
const dir = resolve('.stack-build/docs-lighthouse' + (mobile ? '-mobile' : ''));
mkdirSync(dir, { recursive: true });
const chrome = await launch({
  chromePath: chromium.executablePath(),
  chromeFlags: ['--headless', '--no-sandbox', '--disable-dev-shm-usage'],
});
const results = [];
try {
  for (const [name, path] of [
    ['home', '/docs'],
    ['long', '/docs/sdk/querying'],
    ['api', '/docs/reference/api'],
  ]) {
    const result = await lighthouse(
      `http://localhost:3000${path}`,
      {
        port: chrome.port,
        output: 'json',
        onlyCategories: ['performance', 'accessibility'],
        logLevel: 'error',
      },
      mobile ? undefined : desktopConfig,
    );
    writeFileSync(resolve(dir, `${name}.json`), result.report);
    const scores = {
      page: path,
      preset: mobile ? 'mobile' : 'desktop',
      performance: Math.round(result.lhr.categories.performance.score * 100),
      accessibility: Math.round(result.lhr.categories.accessibility.score * 100),
    };
    results.push(scores);
    console.log(JSON.stringify(scores));
  }
  writeFileSync(resolve(dir, 'scores.json'), JSON.stringify(results, null, 2));
  if (results.some((r) => r.performance < 95 || r.accessibility < 95)) process.exitCode = 1;
} finally {
  await chrome.kill();
}
