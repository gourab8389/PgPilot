export const STACK_ENV = {
  api: process.env.SPERNIX_API_URL ?? 'http://localhost:4000',
  web: process.env.SPERNIX_WEB_URL ?? 'http://localhost:3000',
  gateway: process.env.SPERNIX_GATEWAY_URL ?? 'http://127.0.0.1:4200',
  mailpit: process.env.MAILPIT_URL ?? 'http://localhost:8025',
};
