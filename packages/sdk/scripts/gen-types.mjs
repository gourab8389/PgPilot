#!/usr/bin/env node
// Writes a Database type for createClient<Database>() from a project's OpenAPI document.
//   node scripts/gen-types.mjs --url http://localhost:4200/p/<ref> --key <service_role key> [--schema public] [--out database.types.ts]
// SPERNIX_URL and SPERNIX_SERVICE_KEY work as well. Needs `pnpm build` first.
import { writeFileSync } from 'node:fs';
import { fetchOpenApi, generateTypes } from '../dist/esm/gen-types.js';

const args = Object.fromEntries(
  process.argv.slice(2).flatMap((arg, i, all) => (arg.startsWith('--') ? [[arg.slice(2), all[i + 1]]] : [])),
);
const url = args.url ?? process.env.SPERNIX_URL;
const key = args.key ?? process.env.SPERNIX_SERVICE_KEY;
if (!url || !key) {
  console.error('Usage: node scripts/gen-types.mjs --url <project url> --key <service_role key> [--schema public] [--out file.ts]');
  process.exit(2);
}
const schema = args.schema ?? 'public';
try {
  const spec = await fetchOpenApi(url, key, { schema });
  const text = generateTypes(spec, { schema });
  if (args.out) {
    writeFileSync(args.out, text);
    console.error(`wrote ${args.out}`);
  } else {
    process.stdout.write(text);
  }
} catch (error) {
  console.error(error instanceof Error ? `${error.name}: ${error.message}` : String(error));
  process.exit(1);
}
