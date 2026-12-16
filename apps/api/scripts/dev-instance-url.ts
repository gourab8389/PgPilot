/**
 * DEVELOPMENT ONLY. Prints a connection string of a provisioned project so you can try it with psql:
 *   pnpm --filter @pg-pilot/api dev:instance-url <projectId> [--mode=pooled|session]
 * Without --mode it prints the direct backend address (agent-only, 127.0.0.1).
 * Refuses to run when NODE_ENV=production; the password is decrypted only here, locally.
 */
import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client';
import { buildConnectionStrings } from '@pg-pilot/types';
import { SecretBox } from '../src/secrets/secret-box';

async function main(): Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('dev:instance-url is a development helper and refuses to run in production.');
  }
  const projectId = process.argv[2];
  if (!projectId) throw new Error('Usage: pnpm --filter @pg-pilot/api dev:instance-url <projectId>');
  const key = process.env.SECRETS_ENCRYPTION_KEY;
  if (!key) throw new Error('SECRETS_ENCRYPTION_KEY is not set (see apps/api/.env.example).');

  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
  });
  try {
    const instance = await prisma.projectInstance.findUnique({ where: { projectId } });
    if (!instance || !instance.port) {
      throw new Error('That project has no provisioned database (is it ACTIVE?).');
    }
    const password = new SecretBox(key).open(
      { ciphertext: instance.passwordCiphertext, keyId: instance.passwordKeyId },
      projectId,
    );
    const mode = process.argv.find((arg) => arg.startsWith('--mode='))?.slice(7);
    if (mode === 'pooled' || mode === 'session') {
      // The public pooler endpoints, exactly as the Connect tab shows them.
      const strings = buildConnectionStrings({
        host: process.env.DB_PUBLIC_HOST || 'localhost',
        pooledPort: Number(process.env.DB_POOLED_PORT || 6543),
        sessionPort: Number(process.env.DB_SESSION_PORT || 15432),
        database: instance.databaseName,
        role: instance.roleName,
        password,
      });
      console.log(strings[mode].uri);
      return;
    }
    const url = new URL(`postgresql://${instance.host}:${instance.port}/${instance.databaseName}`);
    url.username = instance.roleName;
    url.password = password;
    console.log(url.toString());
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: Error) => {
  console.error(error.message);
  process.exit(1);
});
