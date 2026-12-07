import { defineConfig } from '@playwright/test';
import base from './playwright.config';
const api = 'http://localhost:4500',
  web = 'http://localhost:3500',
  agent = 'http://127.0.0.1:4110';
process.env.SPERNIX_E2E_API_URL = api;
process.env.SPERNIX_E2E_WEB_URL = web;
process.env.AGENT_URL = agent;
process.env.SPERNIX_E2E_AGENT_PORT = '4110';
const mail = {
  SMTP_HOST: 'localhost',
  SMTP_PORT: '1025',
  SMTP_USER: 'mailpit',
  SMTP_PASSWORD: 'mailpit',
  SMTP_FROM: 'PG Pilot <noreply@spernix.local>',
  ALLOW_REAL_SMTP: '0',
};
export default defineConfig({
  ...base,
  testMatch: ['tables.spec.ts', 'tables-performance.spec.ts'],
  projects: [base.projects![0]!],
  use: { ...base.use, baseURL: web },
  webServer: [
    {
      command: 'pnpm --dir ../agent start',
      env: { PORT: '4110' },
      url: `${agent}/health`,
      reuseExistingServer: false,
      timeout: 120000,
    },
    {
      command: 'pnpm --dir ../api start',
      env: { ...mail, PORT: '4500', APP_URL: web, CORS_ORIGINS: web, AGENT_URL: agent },
      url: `${api}/health`,
      reuseExistingServer: false,
      timeout: 120000,
    },
    {
      command: 'pnpm exec next start --port 3500',
      url: web,
      reuseExistingServer: false,
      timeout: 120000,
    },
  ],
});
