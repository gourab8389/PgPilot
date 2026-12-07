/* eslint-disable @typescript-eslint/no-explicit-any */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  defaultStoragePolicies,
  storageVerdict,
  STORAGE_OPERATIONS,
  STORAGE_POLICY_RULES,
} from '@pg-pilot/types';
import { decodeAgentStream, verifyAgentSignature } from '@pg-pilot/types/agent-signing';
import { signHs256, signProjectKey } from '@pg-pilot/types/project-keys';
import { createGateway, type Gateway } from './app';
import { loadEnv } from './env';
import type { DirectoryLike, ProjectInfo, StorageBucketInfo } from './directory';

const agentSecret = 'fake-agent-secret-'.repeat(4);
const projectSecret = 'fake-project-secret-'.repeat(4);
const objects = new Map<string, { body: Buffer; owner: string | null; contentType: string }>();
const uploads = new Map<
  string,
  { key: string; owner: string | null; contentType: string; parts: Map<number, Buffer> }
>();
const projects = new Map<string, ProjectInfo>();
const buckets = new Map<string, StorageBucketInfo>();
const logs: string[] = [];
const audits: any[] = [];
const objectId = (bucket: string, key: string) => `${bucket}:${key}`;
const etag = (body: Buffer) => `"${createHash('sha256').update(body).digest('hex')}"`;
let gateway: Gateway;
let base: string;
let agentUrl: string;
const agent = createServer((req, res) => {
  void (async () => {
    const url = new URL(req.url!, 'http://agent');
    const isPart = url.pathname.endsWith('/part');
    const chunks: Buffer[] = [];
    if (!isPart) for await (const value of req) chunks.push(Buffer.from(value));
    const raw = Buffer.concat(chunks);
    if (
      verifyAgentSignature(
        agentSecret,
        { method: req.method!, path: req.url!, body: isPart ? '' : raw },
        String(req.headers['x-spx-timestamp']),
        String(req.headers['x-spx-signature']),
        Date.now(),
        String(req.headers['x-spx-nonce']),
      ) !== 'ok'
    ) {
      res.writeHead(401).end();
      return;
    }
    const json = (body: unknown) => {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    };
    const bucket = url.pathname.split('/')[4]!;
    if (url.pathname === '/v1/storage/usage') {
      const input = JSON.parse(raw.toString());
      const out: any = {};
      for (const name of input.buckets)
        out[name] = {
          bytes: [...objects]
            .filter(([key]) => key.startsWith(`${name}:`))
            .reduce((sum, [, o]) => sum + o.body.length, 0),
        };
      return json(out);
    }
    if (isPart) {
      const meta = JSON.parse(Buffer.from(url.searchParams.get('meta')!, 'base64url').toString());
      const bytes: Buffer[] = [];
      for await (const value of decodeAgentStream(
        req,
        agentSecret,
        String(req.headers['x-spx-signature']),
        meta.size,
      ))
        bytes.push(Buffer.from(value));
      const body = Buffer.concat(bytes);
      uploads.get(meta.uploadId)!.parts.set(meta.partNumber, body);
      return json({ etag: etag(body) });
    }
    if (url.pathname.endsWith('/download') || url.pathname.endsWith('/public-object')) {
      const name = url.pathname.endsWith('/public-object') ? url.pathname.split('/')[4]! : bucket;
      const object = objects.get(objectId(name, url.searchParams.get('key')!));
      if (!object) {
        res.writeHead(404).end();
        return;
      }
      let body = object.body;
      const match = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
      if (match) {
        const from = Number(match[1]);
        const to = match[2] ? Number(match[2]) : body.length - 1;
        res.statusCode = 206;
        res.setHeader('content-range', `bytes ${from}-${to}/${body.length}`);
        body = body.subarray(from, to + 1);
      }
      res.setHeader('content-type', object.contentType);
      res.setHeader('content-length', body.length);
      res.setHeader('etag', etag(object.body));
      res.end(body);
      return;
    }
    const input = JSON.parse(raw.toString());
    const key = objectId(bucket, input.key);
    switch (input.op) {
      case 'head': {
        const o = objects.get(key);
        return json({
          object: o
            ? {
                size: o.body.length,
                owner: o.owner,
                contentType: o.contentType,
                etag: etag(o.body),
              }
            : null,
        });
      }
      case 'list':
        return json({
          prefixes: [],
          objects: [...objects]
            .filter(
              ([key, o]) =>
                key.startsWith(`${bucket}:${input.prefix}`) &&
                (input.owner === undefined || input.owner === o.owner),
            )
            .map(([key, o]) => ({
              key: key.slice(bucket.length + 1),
              size: o.body.length,
              etag: etag(o.body),
            })),
          nextCursor: null,
        });
      case 'start': {
        const id = randomUUID();
        uploads.set(id, {
          key,
          owner: input.owner ?? null,
          contentType: input.contentType,
          parts: new Map(),
        });
        return json({ uploadId: id });
      }
      case 'complete': {
        const u = uploads.get(input.uploadId)!;
        objects.set(u.key, {
          body: Buffer.concat(input.parts.map((p: any) => u.parts.get(p.partNumber)!)),
          owner: u.owner,
          contentType: u.contentType,
        });
        uploads.delete(input.uploadId);
        return json({ completed: true });
      }
      case 'abort':
        uploads.delete(input.uploadId);
        return json({ aborted: true });
      case 'delete':
        objects.delete(key);
        return json({ deleted: true });
      case 'empty':
        objects.set(key, {
          body: Buffer.alloc(0),
          owner: input.owner ?? null,
          contentType: input.contentType,
        });
        return json({ uploaded: true });
      case 'copy': {
        const o = objects.get(objectId(bucket, input.from))!;
        objects.set(objectId(bucket, input.to), { ...o, owner: input.owner ?? o.owner });
        return json({ copied: true });
      }
    }
    res.writeHead(404).end();
  })().catch(() => {
    res.writeHead(400).end();
  });
});

const env = () =>
  loadEnv({
    NODE_ENV: 'test',
    AGENT_SHARED_SECRET: agentSecret,
    SECRETS_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
    DATABASE_URL: 'postgres://unused',
    REDIS_URL: process.env.REDIS_URL ?? 'redis://localhost:6389',
    LOG_LEVEL: 'info',
    STORAGE_RATE_LIMIT_PER_PROJECT: '1000',
    STORAGE_RATE_LIMIT_PER_KEY: '500',
  });
const directory: DirectoryLike = {
  get: async (ref) => projects.get(ref) ?? null,
  invalidate: () => undefined,
  dataApiTargets: async () => [],
  ping: async () => true,
  close: async () => undefined,
  publicBucket: async (id, name) => {
    const b = buckets.get(id);
    return b?.public && b.name === name ? { backendName: b.backendName } : null;
  },
  storageBucket: async (id, name) => {
    const b = buckets.get(id);
    return b?.name === name ? b : null;
  },
  storageBuckets: async (id) => [buckets.get(id)!.backendName],
  storageAudit: async (_b, action, metadata) => {
    audits.push({ action, metadata });
  },
};
function fixture() {
  const ref = randomBytes(10).toString('hex');
  const id = randomUUID();
  const project: ProjectInfo = {
    ref,
    projectId: id,
    status: 'ACTIVE',
    tier: 'STARTER',
    instanceId: randomUUID(),
    roleName: 'spx_test',
    agentUrl,
    jwtSecret: projectSecret,
    dataApi: {
      enabled: false,
      exposedSchemas: [],
      maxRows: 1000,
      corsOrigins: ['https://allowed.example'],
      internalSecret: null,
    },
    realtime: { enabled: false, tables: [] },
    loadedAt: Date.now(),
  };
  const bucket: StorageBucketInfo = {
    id: randomUUID(),
    projectId: id,
    organizationId: randomUUID(),
    name: 'assets',
    backendName: `spx-${ref}-12345678`,
    public: false,
    sizeLimitBytes: 1024 * 1024,
    maxFileSizeBytes: 100000,
    allowedMimeTypes: ['text/plain'],
    policies: defaultStoragePolicies(),
  };
  projects.set(ref, project);
  buckets.set(id, bucket);
  const now = Math.floor(Date.now() / 1000);
  return {
    ref,
    project,
    bucket,
    anon: signProjectKey(projectSecret, { ref, role: 'anon', iat: now - 10 }),
    service: signProjectKey(projectSecret, { ref, role: 'service_role', iat: now - 10 }),
    alice: signHs256(projectSecret, { role: 'authenticated', sub: 'alice', exp: now + 3600 }),
    bob: signHs256(projectSecret, { role: 'authenticated', sub: 'bob', exp: now + 3600 }),
  };
}
const call = (
  f: ReturnType<typeof fixture>,
  path: string,
  key: string | undefined,
  method = 'GET',
  body?: unknown,
  extra: Record<string, string> = {},
) =>
  fetch(`${base}/p/${f.ref}/storage/v1${path}`, {
    method,
    headers: {
      ...(key ? { apikey: key } : {}),
      ...(typeof body === 'string'
        ? { 'content-type': 'text/plain' }
        : body
          ? { 'content-type': 'application/json' }
          : {}),
      ...extra,
    },
    body: typeof body === 'string' ? body : body === undefined ? undefined : JSON.stringify(body),
  });
beforeAll(async () => {
  await new Promise<void>((done) => agent.listen(0, '127.0.0.1', done));
  agentUrl = `http://127.0.0.1:${(agent.address() as AddressInfo).port}`;
  gateway = await createGateway(env(), {
    directory,
    logStream: {
      write: (line) => {
        logs.push(line);
      },
    },
  });
  await gateway.app.listen({ host: '127.0.0.1', port: 0 });
  base = `http://127.0.0.1:${(gateway.app.server.address() as AddressInfo).port}`;
}, 30000);
afterAll(async () => {
  await gateway.close();
  agent.closeAllConnections();
  await new Promise<void>((done) => agent.close(() => done()));
});

describe('shared policy matrix', () => {
  for (const operation of STORAGE_OPERATIONS)
    for (const rule of STORAGE_POLICY_RULES) {
      it(`${operation}/${rule} defaults and role isolation`, () => {
        const check = (role: 'anon' | 'authenticated' | 'service_role', sub?: string) =>
          storageVerdict({
            identity: { role, sub },
            operation,
            rule,
            public: false,
            owner: 'alice',
          }).allowed;
        expect(check('service_role')).toBe(true);
        expect(check('anon')).toBe(rule === 'ANON');
        expect(check('authenticated', 'alice')).toBe(rule !== 'NONE');
        expect(check('authenticated', 'bob')).toBe(rule === 'AUTHENTICATED' || rule === 'ANON');
      });
    }
});
it('enforces unknown ref, invalid/expired auth, default deny and service bypass', async () => {
  const f = fixture();
  expect((await call(f, '/bucket/assets', undefined)).status).toBe(401);
  expect((await call(f, '/bucket/assets', 'wrong')).status).toBe(401);
  expect(
    (
      await call(
        f,
        '/bucket/assets',
        signHs256(projectSecret, { role: 'authenticated', sub: 'alice', exp: 1 }),
      )
    ).status,
  ).toBe(401);
  expect((await call(f, '/bucket/assets', f.anon)).status).toBe(403);
  expect((await call(f, '/bucket/assets', f.service)).status).toBe(200);
  expect(
    (await call({ ...f, ref: randomBytes(10).toString('hex') }, '/bucket/assets', f.service))
      .status,
  ).toBe(404);
  const other = fixture();
  expect((await call(other, '/bucket/assets', f.service)).status).toBe(401);
});
it('streams, enforces OWNER_ONLY across two JWTs, lists owners, ranges, copies, moves and removes', async () => {
  const f = fixture();
  for (const op of STORAGE_OPERATIONS) f.bucket.policies[op] = 'OWNER_ONLY';
  expect(
    (await call(f, '/object/assets/private-name-marker.txt', f.alice, 'POST', 'row-content-marker'))
      .status,
  ).toBe(200);
  expect((await call(f, '/object/assets/private-name-marker.txt', f.bob)).status).toBe(403);
  const get = await call(f, '/object/assets/private-name-marker.txt', f.alice, 'GET', undefined, {
    range: 'bytes=0-2',
  });
  expect(get.status).toBe(206);
  expect(await get.text()).toBe('row');
  expect(
    (
      await call(f, '/object/assets/private-name-marker.txt', f.alice, 'GET', undefined, {
        'if-none-match': etag(Buffer.from('row-content-marker')),
      })
    ).status,
  ).toBe(304);
  expect(
    ((await (await call(f, '/list/assets', f.bob, 'POST', {})).json()) as any).objects,
  ).toHaveLength(0);
  expect(
    (
      await call(f, '/object/copy', f.alice, 'POST', {
        bucket: 'assets',
        from: 'private-name-marker.txt',
        to: 'copy.txt',
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await call(f, '/object/move', f.alice, 'POST', {
        bucket: 'assets',
        from: 'copy.txt',
        to: 'moved.txt',
      })
    ).status,
  ).toBe(200);
  expect((await call(f, '/object/assets/copy.txt', f.service)).status).toBe(404);
  expect(
    (
      await call(f, '/object/assets', f.alice, 'DELETE', {
        paths: ['moved.txt', 'private-name-marker.txt'],
      })
    ).status,
  ).toBe(200);
});
it('binds signed links to role-purpose/path/method/size and invalidates on rotation', async () => {
  const f = fixture();
  await call(f, '/object/assets/file.txt', f.service, 'POST', 'signed text');
  const signed = (await (
    await call(f, '/sign/assets', f.service, 'POST', { path: 'file.txt' })
  ).json()) as any;
  const link = `${base}${signed.signedUrl}`;
  expect((await fetch(link)).status).toBe(200);
  expect((await fetch(link.replace('file.txt', 'other.txt'))).status).toBe(401);
  expect((await fetch(`${link}x`)).status).toBe(401);
  const token = new URL(link).searchParams.get('token')!;
  expect((await call(f, '/bucket/assets', token)).status).toBe(401);
  f.project.jwtSecret = 'rotated-secret'.repeat(4);
  expect((await fetch(link)).status).toBe(401);
});
it('validates size/MIME/quota before signing, rejects crafted paths and CORS leaks, and keeps logs clean', async () => {
  const f = fixture();
  expect(
    (await call(f, '/sign/assets', f.service, 'POST', { path: 'x', method: 'PUT', size: 200000 }))
      .status,
  ).toBe(413);
  expect(
    (
      await call(f, '/sign/assets', f.service, 'POST', {
        path: 'x',
        method: 'PUT',
        size: 10,
        contentType: 'image/png',
      })
    ).status,
  ).toBe(415);
  f.bucket.sizeLimitBytes = 1;
  expect(
    (
      await call(f, '/sign/assets', f.service, 'POST', {
        path: 'x',
        method: 'PUT',
        size: 10,
        contentType: 'text/plain',
      })
    ).status,
  ).toBe(413);
  expect((await call(f, '/object/assets/%252fsecret', f.service, 'POST', 'x')).status).toBe(400);
  const cors = await call(f, '/bucket/assets', undefined, 'OPTIONS', undefined, {
    origin: 'https://allowed.example',
  });
  expect(cors.headers.get('access-control-allow-origin')).toBe('https://allowed.example');
  expect(
    (
      await call(f, '/bucket/assets', f.service, 'GET', undefined, {
        origin: 'https://denied.example',
      })
    ).headers.get('access-control-allow-origin'),
  ).toBeNull();
  for (const secret of [
    f.service,
    f.anon,
    'row-content-marker',
    'private-name-marker.txt',
    '?token=',
  ])
    expect(logs.join('')).not.toContain(secret);
  expect(JSON.stringify(audits)).not.toContain('private-name-marker.txt');
});

it('resumes multipart parts, refuses another owner, keeps incomplete data invisible, and aborts cleanly', async () => {
  const f = fixture();
  f.bucket.maxFileSizeBytes = 20 * 1024 ** 2;
  f.bucket.sizeLimitBytes = 30 * 1024 ** 2;
  for (const op of STORAGE_OPERATIONS) f.bucket.policies[op] = 'OWNER_ONLY';
  const begun = await call(f, '/multipart/assets/start', f.alice, 'POST', {
    path: 'resumed.txt',
    size: 6 * 1024 ** 2,
    contentType: 'text/plain',
    partSize: 5 * 1024 ** 2,
  });
  expect(begun.status).toBe(200);
  const state = (await begun.json()) as any;
  expect((await call(f, `/multipart/assets/${state.uploadId}`, f.bob)).status).toBe(403);
  const part = (n: number, bytes: number) =>
    fetch(`${base}/p/${f.ref}/storage/v1/multipart/assets/${state.uploadId}/${n}`, {
      method: 'PUT',
      headers: { apikey: f.alice, 'content-type': 'application/octet-stream' },
      body: Buffer.alloc(bytes, 97),
    });
  expect((await part(1, 5 * 1024 ** 2)).status).toBe(200);
  expect(
    ((await (await call(f, `/multipart/assets/${state.uploadId}`, f.alice)).json()) as any).parts,
  ).toHaveLength(1);
  expect((await call(f, '/object/assets/resumed.txt', f.service)).status).toBe(404);
  expect(
    (await call(f, `/multipart/assets/${state.uploadId}/complete`, f.alice, 'POST', {})).status,
  ).toBe(400);
  expect((await part(2, 1024 ** 2)).status).toBe(200);
  expect(
    (await call(f, `/multipart/assets/${state.uploadId}/complete`, f.alice, 'POST', {})).status,
  ).toBe(200);
  const abortState = (await (
    await call(f, '/multipart/assets/start', f.alice, 'POST', {
      path: 'aborted.txt',
      size: 100,
      contentType: 'text/plain',
    })
  ).json()) as any;
  expect(
    (await call(f, `/multipart/assets/${abortState.uploadId}`, f.alice, 'DELETE')).status,
  ).toBe(200);
  expect((await call(f, '/object/assets/aborted.txt', f.service)).status).toBe(404);
  expect([...uploads.values()].some((u) => u.key.endsWith(':aborted.txt'))).toBe(false);
});
it('consumes signed uploads with exact MIME/size, expires signed downloads and limits requests', async () => {
  const f = fixture();
  const signed = (await (
    await call(f, '/sign/assets', f.service, 'POST', {
      path: 'token.txt',
      method: 'PUT',
      size: 4,
      contentType: 'text/plain',
    })
  ).json()) as any;
  expect(
    (
      await fetch(`${base}${signed.signedUrl}`, {
        method: 'PUT',
        headers: { 'content-type': 'image/png' },
        body: 'test',
      })
    ).status,
  ).toBe(415);
  expect(
    (
      await fetch(`${base}${signed.signedUrl}`, {
        method: 'PUT',
        headers: { 'content-type': 'text/plain' },
        body: 'test',
      })
    ).status,
  ).toBe(200);
  const get = (await (
    await call(f, '/sign/assets', f.service, 'POST', { path: 'token.txt', expiresIn: 1 })
  ).json()) as any;
  await new Promise((resolve) => setTimeout(resolve, 1100));
  expect((await fetch(`${base}${get.signedUrl}`)).status).toBe(401);
  const limited = await createGateway({ ...env(), STORAGE_RATE_LIMIT_PER_KEY: 1 }, { directory });
  await limited.app.listen({ host: '127.0.0.1', port: 0 });
  try {
    const url = `http://127.0.0.1:${(limited.app.server.address() as AddressInfo).port}/p/${f.ref}/storage/v1/bucket/assets`;
    // A fresh key ensures no counter from previous calls is reused.
    const key = signHs256(projectSecret, {
      role: 'authenticated',
      sub: randomUUID(),
      exp: Math.floor(Date.now() / 1000) + 60,
    });
    f.bucket.policies.READ = 'AUTHENTICATED';
    expect((await fetch(url, { headers: { apikey: key } })).status).toBe(200);
    expect((await fetch(url, { headers: { apikey: key } })).status).toBe(429);
  } finally {
    await limited.close();
  }
});

for (const operation of STORAGE_OPERATIONS)
  for (const rule of STORAGE_POLICY_RULES) {
    it(`HTTP policy enforcement ${operation}/${rule}`, async () => {
      const f = fixture();
      f.bucket.policies[operation] = rule;
      for (const [identity, key] of [
        ['anon', f.anon],
        ['alice', f.alice],
        ['bob', f.bob],
        ['service', f.service],
      ] as const) {
        const path = `matrix-${operation}-${rule}-${identity}.txt`;
        objects.set(objectId(f.bucket.backendName, path), {
          body: Buffer.from('matrix'),
          owner: 'alice',
          contentType: 'text/plain',
        });
        const allowed =
          identity === 'service' ||
          rule === 'ANON' ||
          (rule === 'AUTHENTICATED' && identity !== 'anon') ||
          (rule === 'OWNER_ONLY' &&
            (identity === 'alice' || (operation === 'LIST' && identity === 'bob')));
        const response =
          operation === 'READ'
            ? await call(f, `/object/assets/${path}`, key)
            : operation === 'WRITE'
              ? await call(f, `/object/assets/${path}`, key, 'POST', 'replace', {
                  'x-upsert': 'true',
                })
              : operation === 'DELETE'
                ? await call(f, '/object/assets', key, 'DELETE', { paths: [path] })
                : await call(f, '/list/assets', key, 'POST', {});
        expect(response.status).toBe(allowed ? 200 : 403);
        if (operation === 'LIST' && rule === 'OWNER_ONLY' && identity === 'bob')
          expect(((await response.json()) as any).objects).toHaveLength(0);
      }
    });
  }
it('serves conditional public reads without granting public writes and cleans wrong-size uploads', async () => {
  const f = fixture();
  f.bucket.public = true;
  objects.set(objectId(f.bucket.backendName, 'public.txt'), {
    body: Buffer.from('public'),
    owner: null,
    contentType: 'text/plain',
  });
  const publicUrl = `${base}/p/${f.ref}/storage/v1/object/public/assets/public.txt`;
  const first = await fetch(publicUrl);
  expect(first.status).toBe(200);
  expect(
    (await fetch(publicUrl, { headers: { 'if-none-match': first.headers.get('etag')! } })).status,
  ).toBe(304);
  expect((await call(f, '/object/assets/denied.txt', f.anon, 'POST', 'x')).status).toBe(403);
  expect(
    (
      await call(f, '/object/assets/wrong-size.txt', f.service, 'POST', 'x', {
        'x-upload-size': '10',
      })
    ).status,
  ).toBe(400);
  expect(objects.has(objectId(f.bucket.backendName, 'wrong-size.txt'))).toBe(false);
  expect(
    [...uploads.values()].some((u) => u.key === objectId(f.bucket.backendName, 'wrong-size.txt')),
  ).toBe(false);
});

it('checks policies even when move/copy are a no-op on the same path', async () => {
  const f = fixture();
  objects.set(objectId(f.bucket.backendName, 'same.txt'), {
    body: Buffer.from('x'),
    owner: 'alice',
    contentType: 'text/plain',
  });
  expect(
    (
      await call(f, '/object/copy', f.anon, 'POST', {
        bucket: 'assets',
        from: 'same.txt',
        to: 'same.txt',
      })
    ).status,
  ).toBe(403);
  expect(
    (
      await call(f, '/object/move', f.service, 'POST', {
        bucket: 'assets',
        from: 'same.txt',
        to: 'same.txt',
      })
    ).status,
  ).toBe(200);
});

it('counts only in-flight Starter uploads against the concurrent-session limit', async () => {
  const f = fixture();
  const ids: string[] = [];
  try {
    for (let i = 0; i < 20; i++) {
      const response = await call(f, '/multipart/assets/start', f.service, 'POST', {
        path: `active-${i}`,
        size: 1,
        contentType: 'text/plain',
      });
      expect(response.status).toBe(200);
      ids.push(((await response.json()) as any).uploadId);
    }
    expect(
      (
        await call(f, '/multipart/assets/start', f.service, 'POST', {
          path: 'over-active-limit',
          size: 1,
          contentType: 'text/plain',
        })
      ).status,
    ).toBe(429);
  } finally {
    for (const id of ids) await call(f, `/multipart/assets/${id}`, f.service, 'DELETE');
  }
});
it('does not count completed reservations as active uploads while usage settles', async () => {
  const f = fixture();
  for (let i = 0; i < 25; i++)
    expect((await call(f, `/object/assets/completed-${i}`, f.service, 'POST', '')).status).toBe(
      200,
    );
});
