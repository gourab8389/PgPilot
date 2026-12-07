import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, unlinkSync, openSync, closeSync } from 'node:fs';
import { resolve } from 'node:path';
import { createClient } from '@pg-pilot/js';
import { provision } from './provision';
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
const assert = (value: unknown, message: string) => {
  if (!value) throw new Error(message);
};
const root = resolve('../..'),
  build = resolve('.stack-build');
const logFile = resolve(root, 'proof-storage2-load-gateway.log'),
  memoryFile = resolve(build, 'storage-memory.jsonl'),
  stopFile = resolve(build, 'storage-memory.stop'),
  phaseFile = resolve(build, 'storage-memory.phase');
if (existsSync(stopFile)) unlinkSync(stopFile);
writeFileSync(memoryFile, '');
writeFileSync(phaseFile, 'baseline');
let child: ChildProcess | undefined, sampler: ChildProcess | undefined;
async function startGateway() {
  const fd = openSync(logFile, 'a');
  child = spawn(process.execPath, ['dist/main.js'], {
    cwd: resolve(root, 'apps/gateway'),
    env: { ...process.env, GATEWAY_PORT: '4301', STORAGE_REQUEST_TIMEOUT_MS: '600000' },
    stdio: ['ignore', fd, fd],
    windowsHide: true,
  });
  closeSync(fd);
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch('http://127.0.0.1:4301/health')).ok) return;
    } catch {
      // Wait for the child process to bind its HTTP port.
    }
    await delay(100);
  }
  throw new Error('Proof gateway did not start');
}
function stream(size: number, onBytes?: (n: number) => void, slow = false) {
  let emitted = 0;
  return new ReadableStream<Uint8Array>({
    async pull(c) {
      if (emitted >= size) {
        c.close();
        return;
      }
      if (slow) await delay(3);
      const n = Math.min(65536, size - emitted);
      emitted += n;
      c.enqueue(new Uint8Array(n).fill(73));
      onBytes?.(emitted);
    },
  });
}
const { state, cleanup } = await provision({ tier: 'DEDICATED' });
let cleanupOther: undefined | (() => Promise<void>);
try {
  await startGateway();
  const gatewayUrl = `http://127.0.0.1:4301/p/${state.ref}`;
  const bucket = createClient(gatewayUrl, state.serviceKey, {
    retry: false,
    suppressBrowserKeyWarning: true,
  }).storage.from(state.privateBucket);
  const agentPid = Number(
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        '(Get-NetTCPConnection -State Listen -LocalPort 4100 | Select-Object -First 1).OwningProcess',
      ],
      { encoding: 'utf8' },
    ).trim(),
  );
  sampler = spawn(
    'powershell.exe',
    [
      '-NoProfile',
      '-Command',
      `while(-not(Test-Path -LiteralPath $env:PROOF_STOP)){try{$g=Get-Process -Id $env:PROOF_GATEWAY_PID -ErrorAction Stop;$a=Get-Process -Id $env:PROOF_AGENT_PID -ErrorAction Stop;$p=[string](Get-Content -Raw -LiteralPath $env:PROOF_PHASE);$row=@{time=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds();phase=$p;gatewayMiB=$g.WorkingSet64/1MB;agentMiB=$a.WorkingSet64/1MB}|ConvertTo-Json -Compress;[IO.File]::AppendAllText($env:PROOF_OUT,$row+[Environment]::NewLine)}catch{};Start-Sleep -Milliseconds 250}`,
    ],
    {
      env: {
        ...process.env,
        PROOF_GATEWAY_PID: String(child!.pid),
        PROOF_AGENT_PID: String(agentPid),
        PROOF_OUT: memoryFile,
        PROOF_STOP: stopFile,
        PROOF_PHASE: phaseFile,
      },
      stdio: 'ignore',
      windowsHide: true,
    },
  );
  await delay(1800);
  const bytes = 1024 ** 3;
  writeFileSync(phaseFile, 'upload');
  const start = performance.now();
  const upload = await bucket.upload('one-gib-proof.bin', stream(bytes), {
    size: bytes,
    contentType: 'application/octet-stream',
  });
  const seconds = (performance.now() - start) / 1000;
  writeFileSync(phaseFile, 'settled');
  assert(!upload.error, `1 GiB upload failed: ${upload.error?.code}`);
  assert(upload.data?.size === bytes, 'Completed size mismatch');
  const response = await fetch(
    `${gatewayUrl}/storage/v1/object/${state.privateBucket}/one-gib-proof.bin`,
    { method: 'HEAD', headers: { apikey: state.serviceKey } },
  );
  assert(Number(response.headers.get('content-length')) === bytes, 'Stored HEAD size mismatch');
  await delay(1500);
  writeFileSync(stopFile, 'stop');
  await delay(500);
  const rows = readFileSync(memoryFile, 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((s) => JSON.parse(s));
  const phase = (name: string) => rows.filter((r) => r.phase === name);
  const stats = (name: string) =>
    Object.fromEntries(
      ['gatewayMiB', 'agentMiB'].map((field) => {
        const values = phase(name).map((r) => r[field]);
        return [field, { min: Math.min(...values), max: Math.max(...values), last: values.at(-1) }];
      }),
    );
  const during = phase('upload');
  const quarter = (field: string) =>
    [0, 1, 2, 3].map((q) => {
      const values = during
        .slice(Math.floor((q * during.length) / 4), Math.floor(((q + 1) * during.length) / 4))
        .map((r) => r[field]);
      return Number((values.reduce((n, v) => n + v, 0) / Math.max(values.length, 1)).toFixed(1));
    });
  const memory = {
    baseline: stats('baseline'),
    during: stats('upload'),
    settled: stats('settled'),
    quarterMeans: { gatewayMiB: quarter('gatewayMiB'), agentMiB: quarter('agentMiB') },
    samples: during.length,
  };
  console.log(
    JSON.stringify({
      proof: '1 GiB SDK streaming upload',
      bytes,
      seconds: Number(seconds.toFixed(2)),
      MiBPerSecond: Number((bytes / 1024 ** 2 / seconds).toFixed(2)),
      MBPerSecond: Number((bytes / 1e6 / seconds).toFixed(2)),
      memory,
    }),
  );
  assert(during.length >= 2, 'Memory sampler did not observe transfer');
  const other = await provision();
  cleanupOther = other.cleanup;
  const isolation = await fetch(
    `${other.state.gatewayUrl}/storage/v1/bucket/${other.state.privateBucket}`,
    { headers: { apikey: state.serviceKey } },
  );
  assert(isolation.status === 401, 'Cross-project key accepted');
  console.log('Cross-project A key against B bucket: 401');
  await cleanupOther();
  cleanupOther = undefined;
  await delay(11000);
  const batchStart = performance.now();
  const results = await Promise.all(
    Array.from({ length: 200 }, (_, i) =>
      bucket.upload(
        `concurrent-${i}.txt`,
        new Blob(['small-load-body-marker'], { type: 'text/plain' }),
      ),
    ),
  );
  const counts: Record<string, number> = {};
  for (const result of results) {
    const key = result.error ? `${result.error.status}:${result.error.code}` : 'ok';
    counts[key] = (counts[key] ?? 0) + 1;
  }
  console.log(
    JSON.stringify({
      proof: '200 concurrent small uploads',
      counts,
      seconds: Number(((performance.now() - batchStart) / 1000).toFixed(2)),
    }),
  );
  assert(counts.ok === 200, 'Concurrent uploads failed');
  await bucket.remove(Array.from({ length: 100 }, (_, i) => `concurrent-${i}.txt`));
  await bucket.remove(Array.from({ length: 100 }, (_, i) => `concurrent-${i + 100}.txt`));
  let killed = false;
  const broken = await bucket.upload(
    'killed-upload.bin',
    stream(
      64 * 1024 ** 2,
      (n) => {
        if (!killed && n >= 2 * 1024 ** 2) {
          killed = true;
          child!.kill('SIGKILL');
        }
      },
      true,
    ),
    { size: 64 * 1024 ** 2, contentType: 'application/octet-stream' },
  );
  assert(
    killed && broken.error?.code === 'network_error',
    'Kill did not interrupt an active upload with a network error',
  );
  await delay(1200);
  await startGateway();
  const after = await fetch(
    `${gatewayUrl}/storage/v1/object/${state.privateBucket}/killed-upload.bin`,
    { method: 'HEAD', headers: { apikey: state.serviceKey } },
  );
  assert(after.status === 404, 'Interrupted object became visible');
  assert((await fetch('http://127.0.0.1:4100/health')).ok, 'Agent died after disconnect');
  console.log(
    'Gateway killed mid-upload: SDK network_error; after restart object HEAD 404; agent healthy',
  );
  const allLogs = [
    logFile,
    resolve(root, 'proof-storage2-agent-runtime-v3.log'),
    resolve(root, 'proof-storage2-api-runtime.log'),
  ]
    .filter(existsSync)
    .map((p) => readFileSync(p, 'utf8'))
    .join('');
  for (const forbidden of [
    state.anonKey,
    state.serviceKey,
    state.aliceToken,
    state.bobToken,
    'small-load-body-marker',
    'one-gib-proof.bin',
    'killed-upload.bin',
    '?token=',
  ])
    assert(!allLogs.includes(forbidden), 'Log redaction failed');
  console.log(
    'Runtime logs: no project keys, signed queries, proof object names or payload markers',
  );
  assert(!(await bucket.remove(['one-gib-proof.bin'])).error, 'Large object cleanup failed');
  writeFileSync(
    resolve(build, 'storage-proof-results.json'),
    JSON.stringify(
      {
        bytes,
        seconds,
        MiBPerSecond: bytes / 1024 ** 2 / seconds,
        memory,
        concurrent: counts,
        crossProjectStatus: isolation.status,
        killedObjectStatus: after.status,
      },
      null,
      2,
    ),
  );
} finally {
  writeFileSync(stopFile, 'stop');
  sampler?.kill();
  child?.kill('SIGKILL');
  if (cleanupOther) await cleanupOther();
  await cleanup();
}
