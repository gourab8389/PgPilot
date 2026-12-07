import { expect, test } from '@playwright/test';
import { provision } from '../stack/provision';

test('the stack suite passes in a browser with the built bundle', async ({ page }) => {
  test.skip(process.env.RUN_STACK_TESTS !== '1', 'needs the running stack: set RUN_STACK_TESTS=1');
  const origin = `http://127.0.0.1:${process.env.BROWSER_TEST_PORT ?? 4310}`;
  // The page calls the gateway directly, so its origin must be on the project's CORS list.
  const { state, cleanup } = await provision({ corsOrigins: [origin] });
  try {
    const consoleWarnings: string[] = [];
    page.on('console', (message) => message.type() === 'warning' && consoleWarnings.push(message.text()));
    await page.goto('/');
    await expect(page.locator('#status')).toContainText('ready');
    const results = await page.evaluate((stack) => (window as unknown as { __runSuite: (s: unknown) => Promise<unknown> }).__runSuite(stack), state);
    for (const result of results as { name: string; ok: boolean; error?: string }[]) {
      console.log(`${result.ok ? '  ok  ' : '  FAIL'} ${result.name}${result.error ? `: ${result.error}` : ''}`);
    }
    expect((results as { ok: boolean }[]).filter((r) => !r.ok)).toEqual([]);
    // The anon key in a browser is fine: no service_role warning came from the SDK for the anon client...
    // (the suite deliberately silences it for its service_role client).
    expect(consoleWarnings.filter((w) => w.includes('service_role'))).toEqual([]);
  } finally {
    await cleanup();
  }
});
