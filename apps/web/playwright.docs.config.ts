import { defineConfig, devices } from '@playwright/test';
export default defineConfig({
  testDir: './e2e',
  testMatch: /(?:docs|theme)\.spec\.ts/,
  workers: 1,
  timeout: 60000,
  reporter: [['list']],
  use: {
    ...devices['Desktop Chrome'],
    baseURL: 'http://localhost:3000',
    viewport: { width: 1440, height: 1000 },
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'pnpm start',
    url: 'http://localhost:3000/docs',
    reuseExistingServer: !process.env.CI,
    timeout: 120000,
  },
});
