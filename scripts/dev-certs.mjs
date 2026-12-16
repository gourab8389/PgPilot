// DEVELOPMENT ONLY: self-signed TLS certificate for the PgBouncer poolers.
// Writes infra/certs/pooler.crt and pooler.key (gitignored). Production certs come later.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const dir = join(import.meta.dirname, '..', 'infra', 'certs');
mkdirSync(dir, { recursive: true });
const cert = join(dir, 'pooler.crt');
const key = join(dir, 'pooler.key');
if (existsSync(cert) && existsSync(key) && !process.argv.includes('--force')) {
  console.log(`Certificate already exists in ${dir} (use --force to replace).`);
  process.exit(0);
}
// Arguments are passed as an array (no shell).
execFileSync(
  'openssl',
  [
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-sha256',
    '-days',
    '365',
    '-subj',
    '/CN=localhost',
    '-addext',
    'subjectAltName=DNS:localhost,IP:127.0.0.1',
    '-keyout',
    key,
    '-out',
    cert,
  ],
  { stdio: 'inherit' },
);
console.log(`Wrote ${cert} and ${key}`);
