import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { executeSampleProcess, transportCode } from '../apps/web/scripts/docs-sample-process.mjs';

test('external examples leave the parent event loop responsive', async () => {
  let ticks = 0;
  const timer = setInterval(() => ticks++, 10);
  try {
    await executeSampleProcess(
      process.execPath,
      ['-e', 'setTimeout(()=>{},150)'],
      process.env,
      process.cwd(),
    );
    assert.ok(ticks >= 2, 'a blocking child process prevents socket lifecycle callbacks');
  } finally {
    clearInterval(timer);
  }
});

test('failed examples redact credentials and database URLs', async () => {
  const secret = 'sample-credential-never-log-this';
  await assert.rejects(
    executeSampleProcess(
      process.execPath,
      [
        '-e',
        "console.error(process.env.PROBE_SECRET+' postgresql://user:password@host/db');process.exit(1)",
      ],
      { ...process.env, PROBE_SECRET: secret },
      process.cwd(),
    ),
    (error) => {
      assert.ok(!error.message.includes(secret));
      assert.ok(!error.message.includes('user:password'));
      assert.match(error.message, /redacted/);
      return true;
    },
  );
});

test('hung examples time out and transport diagnostics exclude arbitrary messages', async () => {
  await assert.rejects(
    executeSampleProcess(
      process.execPath,
      ['-e', 'setInterval(()=>{},1000)'],
      process.env,
      process.cwd(),
      { timeout: 100 },
    ),
    /timed out/,
  );
  assert.equal(
    transportCode(new Error('fetch failed', { cause: { code: 'UND_ERR_SOCKET' } })),
    'UND_ERR_SOCKET',
  );
  assert.equal(
    transportCode(new Error('fetch failed', { cause: { code: 'secret://value' } })),
    undefined,
  );
});

test('a failed sample is visible in the job summary without artifact storage', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'spernix-docs-ci-'));
  try {
    const output = join(dir, 'summary.md');
    const reports = join(dir, 'packages/sdk/.stack-build');
    await mkdir(reports, { recursive: true });
    await writeFile(
      join(reports, 'docs-sample-results.json'),
      JSON.stringify({
        passed: 38,
        executions: 39,
        uniqueExecutableSamples: 33,
        results: [
          {
            id: 'sql-pooling-transaction',
            mode: 'gateway/platform',
            passed: false,
            errorCode: 'UND_ERR_SOCKET',
          },
        ],
      }),
    );
    const script = fileURLToPath(new URL('./docs-ci-summary.mjs', import.meta.url));
    await executeSampleProcess(
      process.execPath,
      [script, 'samples'],
      { ...process.env, GITHUB_STEP_SUMMARY: output },
      dir,
    );
    const result = await readFile(output, 'utf8');
    assert.match(result, /38\/39/);
    assert.match(result, /sql-pooling-transaction.*FAIL.*UND_ERR_SOCKET/);
    await rm(output);
    await executeSampleProcess(
      process.execPath,
      [script, 'site'],
      { ...process.env, GITHUB_STEP_SUMMARY: output },
      dir,
    );
    assert.match(await readFile(output, 'utf8'), /No results file was produced/);
  } finally {
    assert.equal(dirname(resolve(dir)), resolve(tmpdir()));
    await rm(dir, { recursive: true, force: true });
  }
});
