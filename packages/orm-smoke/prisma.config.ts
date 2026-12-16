import { defineConfig } from 'prisma/config';

// DIRECT_URL (session port) is used by `prisma migrate deploy`.
export default defineConfig({
  schema: 'prisma/schema.prisma',
  datasource: { url: process.env.DIRECT_URL ?? '' },
});
