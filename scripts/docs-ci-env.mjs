// Creates throwaway development configuration on isolated CI runners only.
import { readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
if (process.env.CI !== 'true')
  throw new Error('CI-only configuration; local environment files are never overwritten.');
const agent = randomBytes(48).toString('base64'),
  encryption = randomBytes(32).toString('base64'),
  backup = randomBytes(32).toString('base64');
for (const app of ['api', 'agent', 'gateway', 'web']) {
  let text = readFileSync(`apps/${app}/.env.example`, 'utf8');
  const values = {
    AGENT_SHARED_SECRET: agent,
    SECRETS_ENCRYPTION_KEY: encryption,
    BACKUP_MASTER_KEY: backup,
    JWT_ACCESS_SECRET: randomBytes(48).toString('base64'),
    SHARED_PG_SUPERUSER_PASSWORD: randomBytes(32).toString('hex'),
    STORAGE_ADMIN_TOKEN: randomBytes(32).toString('hex'),
    STORAGE_RPC_SECRET: randomBytes(32).toString('hex'),
    DATABASE_URL: 'postgresql://spernix:spernix@localhost:5434/spernix_meta',
    REDIS_URL: 'redis://localhost:6389',
    SMTP_USER: 'mailpit',
    SMTP_PASSWORD: 'mailpit',
    SMTP_FROM: '"PG Pilot <noreply@spernix.local>"',
  };
  for (const [key, value] of Object.entries(values))
    text = text.replace(new RegExp(`^${key}=.*$`, 'm'), `${key}=${value}`);
  writeFileSync(`apps/${app}/${app === 'web' ? '.env.local' : '.env'}`, text);
}
console.log('Isolated CI environment configured; generated credentials were not printed.');
