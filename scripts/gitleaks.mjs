#!/usr/bin/env node
/**
 * Runs gitleaks with the repo's .gitleaks.toml. Uses a local `gitleaks` binary when one is on
 * PATH, otherwise the official Docker image (Docker is already required for local dev).
 *
 *   node scripts/gitleaks.mjs staged   scan staged changes (pre-commit hook)
 *   node scripts/gitleaks.mjs scan     scan the working tree (pnpm secrets:scan)
 */
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

const GITLEAKS_IMAGE = 'ghcr.io/gitleaks/gitleaks:v8.30.1';
const mode = process.argv[2];
const repo = resolve(import.meta.dirname, '..');

const ARGS = {
  staged: [
    'git',
    '--pre-commit',
    '--staged',
    '--redact',
    '--no-banner',
    '--config',
    '.gitleaks.toml',
  ],
  scan: ['dir', '--redact', '--no-banner', '--config', '.gitleaks.toml', '.'],
};
if (!(mode in ARGS)) {
  console.error('Usage: node scripts/gitleaks.mjs <staged|scan>');
  process.exit(2);
}

function run(command, args) {
  return spawnSync(command, args, { cwd: repo, stdio: 'inherit', shell: false });
}

const local = spawnSync('gitleaks', ['version'], { stdio: 'ignore' });
let result;
if (!local.error && local.status === 0) {
  result = run('gitleaks', ARGS[mode]);
} else {
  // The container runs as another user, so mark the mounted repo as safe for git.
  const inner = `git config --global --add safe.directory /repo && cd /repo && gitleaks ${ARGS[mode].join(' ')}`;
  result = run('docker', [
    'run',
    '--rm',
    '-v',
    `${repo}:/repo`,
    '--entrypoint',
    'sh',
    GITLEAKS_IMAGE,
    '-c',
    inner,
  ]);
  if (result.error) {
    console.error('gitleaks is not installed and Docker is unavailable; cannot scan for secrets.');
    process.exit(1);
  }
}
process.exit(result.status ?? 1);
