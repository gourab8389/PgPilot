import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { createHmac } from 'node:crypto';
import { STACK_ENV } from './env';
import type { StackState } from './suite';

/**
 * Creates a real project on the running stack: user, org, project, tables with row level security,
 * functions, the Data API, Realtime and a public bucket. The project is removed by the returned cleanup
 * (or by `pnpm dev:purge-projects --yes`).
 */
const jar: Record<string, string> = {};
const cookie = () =>
  Object.entries(jar)
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');

async function api(
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; body: any }> {
  const response = await fetch(`${STACK_ENV.api}${path}`, {
    method,
    // External example processes can outlive an idle HTTP socket. Never reuse it or retry a write.
    headers: {
      origin: STACK_ENV.web,
      'content-type': 'application/json',
      cookie: cookie(),
      connection: 'close',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  for (const line of response.headers.getSetCookie()) {
    const [pair = ''] = line.split(';');
    const eq = pair.indexOf('=');
    jar[pair.slice(0, eq)] = pair.slice(eq + 1);
  }
  const text = await response.text();
  let parsed: any = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }
  return { status: response.status, body: parsed };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function verifiedUser(email: string): Promise<void> {
  const signup = await api('POST', '/v1/auth/signup', {
    name: 'SDK Stack',
    email,
    password: 'correct horse battery',
  });
  if (signup.status !== 201)
    throw new Error(`signup failed: ${signup.status} ${JSON.stringify(signup.body)}`);
  for (let i = 0; i < 60; i++) {
    const search = await fetch(
      `${STACK_ENV.mailpit}/api/v1/search?query=${encodeURIComponent(`to:"${email}"`)}`,
    );
    const { messages = [] } = (await search.json()) as { messages?: { ID: string }[] };
    for (const { ID } of messages) {
      const message = (await (await fetch(`${STACK_ENV.mailpit}/api/v1/message/${ID}`)).json()) as {
        Text: string;
      };
      const link = message.Text.match(/https?:\/\/\S+/g)?.find((url) =>
        url.includes('/verify-email'),
      );
      if (link) {
        const verify = await api('POST', '/v1/auth/verify-email', {
          token: new URL(link).searchParams.get('token'),
        });
        if (verify.status >= 300) throw new Error(`verify failed: ${verify.status}`);
        return;
      }
    }
    await sleep(250);
  }
  throw new Error(
    'no verification email in Mailpit (is the API using Mailpit? see the dev environment notes)',
  );
}

export async function provision(
  options: { corsOrigins?: string[]; tier?: 'STARTER' | 'DEDICATED' } = {},
): Promise<{
  state: StackState;
  cleanup: () => Promise<void>;
  query: (sql: string) => Promise<any>;
  connection: () => Promise<{ strings: Record<string, Record<string, string>> }>;
  storageReadKey: () => Promise<{
    endpoint: string;
    region: string;
    accessKeyId: string;
    secretAccessKey: string;
    bucketName: string;
  }>;
}> {
  const email = `sdk-stack-${Date.now()}@example.com`;
  await verifiedUser(email);
  const org = (await api('POST', '/v1/orgs', { name: `SDK Stack ${Date.now()}` })).body
    .slug as string;
  const created = await api('POST', `/v1/orgs/${org}/projects`, {
    name: `SDK ${Date.now()}`,
    environment: 'DEVELOPMENT',
    tier: options.tier ?? 'STARTER',
    postgresVersion: '17',
  });
  if (created.status >= 300)
    throw new Error(`project create failed: ${JSON.stringify(created.body)}`);
  const slug = created.body.slug as string;
  const cleanup = async () => {
    if (process.env.KEEP_TEST_PROJECTS === '1') return;
    const path = `/v1/orgs/${org}/projects/${slug}`;
    const deleted = await api('DELETE', path, { confirmName: created.body.name });
    if (deleted.status >= 300 && deleted.status !== 404) {
      throw new Error(`project deletion failed: ${deleted.status}`);
    }
    for (let i = 0; i < 150; i++) {
      const current = await api('GET', path);
      if (current.status === 404 || current.body?.status === 'DELETED') {
        console.log('SDK test project deprovisioned; live projects created by this run: 0');
        return;
      }
      await sleep(1000);
    }
    throw new Error('test project did not finish deprovisioning');
  };
  try {
    let ref = '';
    for (let i = 0; i < 150; i++) {
      const current = (await api('GET', `/v1/orgs/${org}/projects/${slug}`)).body;
      if (current.status === 'ACTIVE') {
        ref = current.ref;
        break;
      }
      if (current.status === 'FAILED') throw new Error(`project failed: ${current.statusMessage}`);
      await sleep(2000);
    }
    if (!ref) throw new Error('project did not become ACTIVE in time');
    const base = `/v1/orgs/${org}/projects/${ref}`;

    const sql = async (text: string) => {
      const result = await api('POST', `${base}/query`, {
        sql: text,
        mode: 'write',
        confirmed: true,
        timeoutMs: 60000,
      });
      if (result.status >= 300) throw new Error(`sql failed: ${JSON.stringify(result.body)}`);
      if (result.body?.status !== 'ok')
        throw new Error(`sql execution failed: ${JSON.stringify(result.body?.error)}`);
      return result.body;
    };
    await sql(`
    CREATE TABLE authors (id serial PRIMARY KEY, name text NOT NULL);
    CREATE TABLE posts (
      id serial PRIMARY KEY,
      title text NOT NULL UNIQUE,
      body text,
      author_id int REFERENCES authors(id),
      views int NOT NULL DEFAULT 0,
      tags text[] DEFAULT '{}',
      meta jsonb DEFAULT '{}',
      owner text,
      is_public boolean NOT NULL DEFAULT true,
      created_at timestamptz DEFAULT now()
    );
    CREATE TABLE secrets (id serial PRIMARY KEY, value text);
    INSERT INTO secrets (value) VALUES ('top secret');
    CREATE FUNCTION add_numbers(a int, b int) RETURNS int LANGUAGE sql IMMUTABLE AS $$ SELECT a + b $$;
    CREATE FUNCTION posts_by_owner(owner_name text) RETURNS SETOF posts LANGUAGE sql STABLE AS $$ SELECT * FROM posts WHERE owner = owner_name $$;
    ALTER TABLE posts ENABLE ROW LEVEL SECURITY;
    CREATE POLICY posts_public ON posts USING (is_public) WITH CHECK (is_public);
  `);
    await api('PUT', `${base}/data-api/enable`);
    await api('PUT', `${base}/data-api/tables/public/posts/grants`, {
      role: 'anon',
      operations: ['select', 'insert', 'update', 'delete'],
    });
    await api('PUT', `${base}/data-api/tables/public/authors/grants`, {
      role: 'anon',
      operations: ['select'],
    });
    await api('PUT', `${base}/realtime/enable`);
    const published = await api('PUT', `${base}/realtime/tables`, { tables: ['public.posts'] });
    if (published.status >= 300)
      throw new Error(`realtime tables failed: ${JSON.stringify(published.body)}`);

    const keys = (await api('POST', `${base}/api-keys/reveal`)).body as {
      anonKey: string;
      serviceRoleKey: string;
    };

    // A public bucket with one object, through the dashboard API (presigned upload).
    const bucket = await api('POST', `${base}/storage/buckets`, {
      name: 'public-assets',
      public: true,
    });
    if (bucket.status >= 300) throw new Error(`bucket failed: ${JSON.stringify(bucket.body)}`);
    const text = `hello from the SDK stack test ${Date.now()}`;
    const bytes = new TextEncoder().encode(text);
    const signed = await api(
      'POST',
      `${base}/storage/buckets/${bucket.body.id}/objects/upload-url`,
      {
        path: 'docs/hello world.txt',
        size: bytes.length,
        contentType: 'text/plain',
      },
    );
    if (signed.status >= 300) throw new Error(`upload-url failed: ${JSON.stringify(signed.body)}`);
    const put = await fetch(signed.body.url, {
      method: 'PUT',
      headers: signed.body.headers,
      body: bytes,
    });
    if (!put.ok) throw new Error(`upload failed: ${put.status}`);

    if (options.corsOrigins && options.corsOrigins.length > 0) {
      await api('PATCH', `${base}/data-api`, { corsOrigins: options.corsOrigins });
    }
    // Test tooling mints end-user JWTs in memory; no application endpoint exposes the secret.
    const requireGateway = createRequire(resolve('../../apps/gateway/package.json'));
    const { ProjectDirectory } = requireGateway('./dist/directory.js');
    const { loadEnv } = requireGateway('./dist/env.js');
    const directory = new ProjectDirectory(
      loadEnv(parseEnv(readFileSync('../../apps/gateway/.env', 'utf8'))),
    );
    let aliceToken: string;
    let bobToken: string;
    try {
      const project = await directory.get(ref);
      const token = (sub: string) => {
        const h = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
        const p = Buffer.from(
          JSON.stringify({
            role: 'authenticated',
            sub,
            ref,
            exp: Math.floor(Date.now() / 1000) + 7200,
          }),
        ).toString('base64url');
        return `${h}.${p}.${createHmac('sha256', project.jwtSecret).update(`${h}.${p}`).digest('base64url')}`;
      };
      aliceToken = token('alice');
      bobToken = token('bob');
    } finally {
      await directory.close();
    }
    const privateBucket = await api('POST', `${base}/storage/buckets`, {
      name: 'private-assets',
      sizeLimitBytes: options.tier === 'DEDICATED' ? 2 * 1024 ** 3 : 1024 ** 3,
      maxFileSizeBytes: 1024 ** 3,
      allowedMimeTypes: ['text/plain', 'application/octet-stream'],
    });
    if (privateBucket.status >= 300)
      throw new Error(`private bucket failed: ${privateBucket.status}`);
    const policy = await api('PUT', `${base}/storage/buckets/private-assets/policies`, {
      READ: 'OWNER_ONLY',
      WRITE: 'OWNER_ONLY',
      DELETE: 'OWNER_ONLY',
      LIST: 'OWNER_ONLY',
    });
    if (policy.status >= 300) throw new Error(`policy failed: ${policy.status}`);
    const state: StackState = {
      gatewayUrl: `${STACK_ENV.gateway}/p/${ref}`,
      ref,
      anonKey: keys.anonKey,
      serviceKey: keys.serviceRoleKey,
      publicBucket: 'public-assets',
      privateBucket: 'private-assets',
      aliceToken,
      bobToken,
      publicObject: { path: 'docs/hello world.txt', text },
    };
    return {
      state,
      cleanup,
      query: sql,
      storageReadKey: async () => {
        const key = await api('POST', `${base}/storage/keys`, {
          name: 'Docs verification reader',
          scope: 'BUCKET_LIST',
          bucketIds: [bucket.body.id],
          permission: 'READ_ONLY',
        });
        if (key.status >= 300) throw new Error('Scoped S3 key creation failed');
        return { ...key.body, bucketName: bucket.body.s3Name };
      },
      connection: async () => {
        const result = await api('POST', `${base}/connection/reveal`);
        if (result.status >= 300) throw new Error(`Connection reveal failed: ${result.status}`);
        return result.body;
      },
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
