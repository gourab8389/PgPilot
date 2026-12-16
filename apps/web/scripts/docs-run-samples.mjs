import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
if (process.env.RUN_STACK_TESTS !== '1') {
  console.error(
    'Set RUN_STACK_TESTS=1: sample verification creates and removes a real dev project.',
  );
  process.exit(2);
}
const sdk = resolve(import.meta.dirname, '../../../packages/sdk');
const result = spawnSync(
  process.execPath,
  ['scripts/run-stack.mjs', resolve(import.meta.dirname, 'docs-samples.ts')],
  { cwd: sdk, env: process.env, stdio: 'inherit', windowsHide: true },
);
process.exit(result.status ?? 1);
