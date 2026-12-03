/**
 * Development seed: one demo user with a personal organization they own.
 * Runs only when NODE_ENV=development. Idempotent, so it is safe to run repeatedly.
 */
import 'dotenv/config';
import { hash } from '@node-rs/argon2';
import { PrismaPg } from '@prisma/adapter-pg';
import { MembershipRole, OrganizationType, PrismaClient } from '../src/generated/prisma/client';

const MIN_PASSWORD_LENGTH = 12;

async function main(): Promise<void> {
  if (process.env.NODE_ENV !== 'development') {
    console.log(
      `Skipping seed: NODE_ENV is "${process.env.NODE_ENV ?? ''}"; seeding only runs in development.`,
    );
    return;
  }

  const password = process.env.SEED_USER_PASSWORD;
  if (!password || password.length < MIN_PASSWORD_LENGTH) {
    throw new Error(
      `SEED_USER_PASSWORD must be set to at least ${MIN_PASSWORD_LENGTH} characters (see apps/api/.env.example).`,
    );
  }
  const email = (process.env.SEED_USER_EMAIL || 'demo@example.com').trim().toLowerCase();
  const passwordHash = await hash(password); // argon2id with OWASP-recommended defaults

  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
  });

  try {
    const { user, organization } = await prisma.$transaction(async (tx) => {
      const user = await tx.user.upsert({
        where: { email },
        update: {},
        create: { email, passwordHash, name: 'Demo User', emailVerifiedAt: new Date() },
      });
      const organization = await tx.organization.upsert({
        where: { slug: 'demo' },
        update: {},
        create: {
          name: 'Demo User',
          slug: 'demo',
          type: OrganizationType.PERSONAL,
          createdById: user.id,
        },
      });
      await tx.membership.upsert({
        where: { userId_organizationId: { userId: user.id, organizationId: organization.id } },
        update: { role: MembershipRole.OWNER },
        create: { userId: user.id, organizationId: organization.id, role: MembershipRole.OWNER },
      });
      return { user, organization };
    });

    console.log(`Seeded user ${user.email} as OWNER of organization "${organization.slug}".`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
