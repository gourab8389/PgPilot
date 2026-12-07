import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { Agent, request } from 'node:http';
import { WebSocket } from 'ws';
import { createClient } from '@pg-pilot/js';
import { provision } from './provision';

// Benchmark tooling may read local metadata and mint internal tokens; none are printed.
const gatewayRequire = createRequire(resolve('../../apps/gateway/package.json'));
const { createGateway } = gatewayRequire('./dist/app.js');
const { loadEnv } = gatewayRequire('./dist/env.js');
const { ProjectDirectory } = gatewayRequire('./dist/directory.js');
const { AgentClient } = gatewayRequire('./dist/agent.js');
const { authenticate, internalTokenFor } = gatewayRequire('./dist/auth.js');
const phases: Record<string, number[]> = {};
function track(owner: any, method: string, label: string) {
  const original = owner[method];
  owner[method] = async function (...args: any[]) {
    const start = performance.now();
    try {
      return await original.apply(this, args);
    } finally {
      (phases[label] ??= []).push(performance.now() - start);
    }
  };
}
track(ProjectDirectory.prototype, 'get', 'directory lookup');
track(gatewayRequire('./dist/limits.js'), 'hitAll', 'Redis rate limit');
track(gatewayRequire('./dist/rest.js'), 'proxyRest', 'runtime and PostgREST response headers');
const authModule = gatewayRequire('./dist/auth.js');
const originalAuth = authModule.cachedAuthenticate;
authModule.cachedAuthenticate = (...args: any[]) => {
  const start = performance.now();
  try {
    return originalAuth(...args);
  } finally {
    (phases['key verification'] ??= []).push(performance.now() - start);
  }
};
const visibility = new Map<number, { start: number; end: number }>();
const originalVisible = AgentClient.prototype.visible;
AgentClient.prototype.visible = async function (...args: any[]) {
  const timing = { start: performance.now(), end: 0 };
  visibility.set(Number(args[2].pk.id), timing);
  try {
    return await originalVisible.apply(this, args);
  } finally {
    timing.end = performance.now();
  }
};
const env = loadEnv({
  ...parseEnv(readFileSync('../../apps/gateway/.env', 'utf8')),
  LOG_LEVEL: 'silent',
  RATE_LIMIT_PER_PROJECT: '1000000',
  RATE_LIMIT_PER_KEY: '1000000',
});
const directory = new ProjectDirectory(env);
const gateway = await createGateway(env);
await gateway.app.listen({ port: 0, host: '127.0.0.1' });
const address = gateway.app.server.address();
const { state, cleanup, query } = await provision();
const keepAlive = new Agent({ keepAlive: true, maxSockets: 100 });
const stats = (values: number[]) => {
  values.sort((a, b) => a - b);
  const at = (p: number) =>
    Number((values[Math.min(values.length - 1, Math.ceil(values.length * p) - 1)] ?? 0).toFixed(2));
  return { p50: at(0.5), p95: at(0.95), p99: at(0.99) };
};
async function load(label: string, url: string, key: string, internal = false) {
  const times: number[] = [];
  const errors: Record<string, number> = {};
  const once = () =>
    new Promise<void>((done, reject) => {
      const start = performance.now();
      const outgoing = request(
        url,
        {
          agent: keepAlive,
          headers: internal ? { authorization: `Bearer ${key}` } : { apikey: key },
        },
        (response) => {
          response.resume();
          response.on('end', () => {
            if (response.statusCode === 200) times.push(performance.now() - start);
            else
              errors[String(response.statusCode)] = (errors[String(response.statusCode)] ?? 0) + 1;
            done();
          });
          response.on('error', reject);
        },
      );
      outgoing.setTimeout(30000, () => outgoing.destroy(new Error('benchmark timeout')));
      outgoing.on('error', reject);
      outgoing.end();
    });
  await once();
  times.length = 0;
  const start = performance.now();
  const cpuStart = process.cpuUsage();
  await Promise.all(
    Array.from({ length: 100 }, async () => {
      while (performance.now() - start < 10000) await once();
    }),
  );
  console.log(
    JSON.stringify({
      label,
      clients: 100,
      seconds: Number(((performance.now() - start) / 1000).toFixed(2)),
      successes: times.length,
      rps: Number((times.length / ((performance.now() - start) / 1000)).toFixed(1)),
      ...stats(times),
      errors,
    }),
  );
  const cpu = process.cpuUsage(cpuStart);
  console.log(
    JSON.stringify({
      label: `${label} benchmark process CPU`,
      userMs: cpu.user / 1000,
      systemMs: cpu.system / 1000,
    }),
  );
  if (label === 'gateway')
    for (const [label, values] of Object.entries(phases))
      console.log(JSON.stringify({ label, samples: values.length, ...stats(values) }));
}
try {
  const seed = await createClient(state.gatewayUrl, state.serviceKey)
    .from('posts')
    .insert(Array.from({ length: 1000 }, (_, i) => ({ title: `bench-${i}` })));
  if (seed.error) throw seed.error;
  const project = await directory.get(state.ref);
  const agent = new AgentClient(env.AGENT_SHARED_SECRET);
  const runtime = await agent.dataApiStatus(project.agentUrl, project.instanceId);
  const internal = internalTokenFor(project, authenticate(state.anonKey, project), 60);
  const path = '/posts?select=id,title&limit=10';
  await load('PostgREST direct', `http://127.0.0.1:${runtime.port}${path}`, internal, true);
  await load(
    'gateway',
    `http://127.0.0.1:${address.port}/p/${state.ref}/rest/v1${path}`,
    state.anonKey,
  );
  // The instrumented gateway shares an event loop with the generator above. Also measure the
  // normal gateway process so that instrumentation and generator CPU do not hide its capacity.
  await load('gateway separate process', `${state.gatewayUrl}/rest/v1${path}`, state.anonKey);
  const plan = await query(
    'EXPLAIN (ANALYZE, FORMAT JSON) SELECT id, title FROM public.posts WHERE is_public LIMIT 10',
  );
  console.log(
    JSON.stringify({
      label: 'database EXPLAIN (single execution, not concurrent)',
      plan: plan.statements[0].rows,
    }),
  );
  const client = createClient(`http://127.0.0.1:${address.port}/p/${state.ref}`, state.serviceKey, {
    WebSocket: WebSocket as never,
  });
  const latencies: number[] = [];
  const listen: number[] = [];
  const reread: number[] = [];
  const hop: number[] = [];
  const started = new Map<string, number>();
  let subscribed = false;
  const channel = client
    .channel('latency')
    .on('postgres_changes', { event: 'INSERT', table: 'posts' }, (event) => {
      const title = String(event.new?.title);
      const at = started.get(title);
      if (at !== undefined) {
        const now = performance.now();
        latencies.push(now - at);
        const timing = visibility.get(Number(event.new?.id));
        if (timing) {
          listen.push(timing.start - at);
          reread.push(timing.end - timing.start);
          hop.push(now - timing.end);
        }
      }
    })
    .subscribe((status) => {
      subscribed = status === 'SUBSCRIBED';
    });
  const until = async (test: () => boolean) => {
    const deadline = Date.now() + 15000;
    while (!test()) {
      if (Date.now() > deadline) throw new Error('realtime benchmark timed out');
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };
  try {
    await until(() => subscribed);
    for (let i = 0; i < 100; i++) {
      const title = `latency-${i}`;
      started.set(title, performance.now());
      const inserted = await client.from('posts').insert({ title });
      if (inserted.error) throw inserted.error;
      await until(() => latencies.length === i + 1);
    }
    console.log(
      JSON.stringify({
        label: 'realtime request start to delivered event',
        samples: latencies.length,
        ...stats(latencies),
      }),
    );
    for (const [label, values] of [
      ['REST write + commit + LISTEN/agent stream', listen],
      ['visibility re-read roundtrip', reread],
      ['gateway ordering + WebSocket hop', hop],
    ] as const) {
      console.log(JSON.stringify({ label, samples: values.length, ...stats(values) }));
    }
  } finally {
    client.removeChannel(channel);
  }
} finally {
  keepAlive.destroy();
  await gateway.close();
  await directory.close();
  await cleanup();
}
