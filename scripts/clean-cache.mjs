// Removes Turborepo and Next.js build caches (they can grow to several GB).
import { readdirSync, rmSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const targets = [join(root, '.turbo', 'cache')];
const apps = join(root, 'apps');
for (const app of readdirSync(apps)) targets.push(join(apps, app, '.next', 'cache'));

for (const target of targets) {
  if (!existsSync(target)) continue;
  rmSync(target, { recursive: true, force: true });
  console.log(`removed ${target}`);
}
