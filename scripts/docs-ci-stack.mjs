// Owns only the backend processes started for the docs sample job.
import { spawn } from 'node:child_process';
import { openSync, closeSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
if (process.env.CI !== 'true')
  throw new Error('Use the existing dev stack for local sample verification.');
const children = [];
mkdirSync('.stack-build', { recursive: true });
try {
  for (const [app, port] of [
    ['agent', 4100],
    ['api', 4000],
    ['gateway', 4200],
  ]) {
    const log = openSync(`.stack-build/docs-${app}.log`, 'w');
    const child = spawn('pnpm', ['start'], {
      cwd: resolve('apps', app),
      stdio: ['ignore', log, log],
      detached: true,
      env: process.env,
    });
    children.push(child);
    closeSync(log);
    let ready = false;
    for (let i = 0; i < 120; i++) {
      try {
        if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) {
          ready = true;
          break;
        }
      } catch {}
      await new Promise((r) => setTimeout(r, 500));
    }
    if (!ready)
      throw new Error(`${app} did not become ready; inspect the restricted CI runtime log.`);
  }
  const sample = spawn('pnpm', ['--filter', '@pg-pilot/web', 'docs:samples'], {
    stdio: 'inherit',
    env: { ...process.env, RUN_STACK_TESTS: '1' },
  });
  const code = await new Promise((resolve, reject) => {
    sample.once('error', reject);
    sample.once('exit', resolve);
  });
  if (code !== 0) process.exitCode = 1;
} finally {
  for (const child of children.reverse())
    if (child.pid) {
      try {
        process.kill(-child.pid, 'SIGTERM');
      } catch {}
    }
}
