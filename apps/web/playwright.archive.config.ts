import { defineConfig } from '@playwright/test';
import base from './playwright.tables.config';
export default defineConfig({
  ...base,
  testMatch: ['archive-storage.spec.ts'],
  webServer: [
    ...(Array.isArray(base.webServer) ? base.webServer : [base.webServer!]),
    {
      command: 'pnpm --dir ../api start',
      env: {
        PORT: '4501',
        APP_URL: 'http://localhost:3500',
        CORS_ORIGINS: 'http://localhost:3500',
        AGENT_URL: 'http://127.0.0.1:4110',
        SMTP_HOST: 'localhost',
        SMTP_PORT: '1025',
        SMTP_USER: 'mailpit',
        SMTP_PASSWORD: 'mailpit',
        SMTP_FROM: 'PG Pilot <noreply@spernix.local>',
        ALLOW_REAL_SMTP: '0',
      },
      url: 'http://localhost:4501/health',
      reuseExistingServer: false,
      timeout: 120000,
    },
  ],
});
