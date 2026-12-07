import { defineConfig, devices } from '@playwright/test';

/**
 * Browser tests against the real stack. Prerequisites: `pnpm infra:up`, `pnpm db:migrate`,
 * `pnpm build`, and apps/api/.env + apps/web/.env.local. Emails are read from Mailpit.
 *
 *   pnpm --filter @pg-pilot/web test:e2e      smoke tests (project "chromium")
 *   pnpm --filter @pg-pilot/web screenshots   writes ./screenshots (project "screenshots")
 */
export default defineConfig({
  testDir: './e2e',
  // The flows share one API and its per-IP rate limits, so run one test at a time.
  fullyParallel: false,
  workers: 1,
  // Deletes the projects the tests created (see e2e/support/teardown.ts).
  globalTeardown: './e2e/support/teardown.ts',
  reporter: [['list']],
  timeout: 120_000,
  expect: { timeout: 10_000 },
  use: {
    baseURL: 'http://localhost:3000',
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
      testIgnore: /screenshots.*\.spec\.ts/,
    },
    {
      name: 'screenshots',
      use: { ...devices['Desktop Chrome'] },
      testMatch: /screenshots.*\.spec\.ts/,
    },
  ],
  webServer: [
    {
      // Real agent: projects are provisioned in Docker (Docker must be running).
      command: 'pnpm --dir ../agent start',
      url: 'http://127.0.0.1:4100/health',
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
    {
      command: 'pnpm --dir ../api start',
      // Mail always goes to Mailpit during tests, whatever SMTP a developer has in apps/api/.env.
      env: {
        SMTP_HOST: 'localhost',
        SMTP_PORT: '1025',
        // Mailpit accepts any login; an empty value would not survive on Windows.
        SMTP_USER: 'mailpit',
        SMTP_PASSWORD: 'mailpit',
        SMTP_FROM: 'PG Pilot <noreply@spernix.local>',
        ALLOW_REAL_SMTP: '0',
      },
      url: 'http://localhost:4000/health',
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
    {
      // The gateway: the public door for the Data API and Realtime.
      command: 'pnpm --dir ../gateway start',
      url: 'http://127.0.0.1:4200/health',
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
    {
      command: 'pnpm start',
      url: 'http://localhost:3000',
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
  ],
});
