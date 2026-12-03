import 'dotenv/config';
import { defineConfig } from 'prisma/config';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
    seed: 'tsx prisma/seed.ts',
  },
  datasource: {
    // Read lazily so `prisma generate` (and therefore builds) works without a database URL;
    // commands that need the database fail with a clear error when it is missing.
    url: process.env.DATABASE_URL,
  },
});
