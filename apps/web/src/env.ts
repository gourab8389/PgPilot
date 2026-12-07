import { z } from 'zod';

/**
 * Public runtime configuration, validated once. Imported by next.config.ts so `next build`
 * and `next dev` fail immediately with a clear message when a variable is missing or invalid.
 * Each variable is referenced literally so Next.js can inline it into client bundles.
 */
const schema = z.object({
  NEXT_PUBLIC_API_URL: z.url(),
  NEXT_PUBLIC_APP_URL: z.url(),
});

const parsed = schema.safeParse({
  NEXT_PUBLIC_API_URL: process.env.NEXT_PUBLIC_API_URL,
  NEXT_PUBLIC_APP_URL: process.env.NEXT_PUBLIC_APP_URL,
});

if (!parsed.success) {
  const problems = parsed.error.issues
    .map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`)
    .join('\n');
  throw new Error(
    `Invalid apps/web environment:\n${problems}\nSet them in apps/web/.env.local (see apps/web/.env.example).`,
  );
}

export const env = {
  /** API origin without a trailing slash, e.g. http://localhost:4000 */
  apiUrl: parsed.data.NEXT_PUBLIC_API_URL.replace(/\/+$/, ''),
  appUrl: parsed.data.NEXT_PUBLIC_APP_URL.replace(/\/+$/, ''),
};
