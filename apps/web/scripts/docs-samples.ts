/* eslint-disable @typescript-eslint/no-explicit-any */
import { createRequire } from 'node:module';
import {
  readFileSync,
  writeFileSync,
  readdirSync,
  mkdirSync,
  existsSync,
  copyFileSync,
} from 'node:fs';
import { resolve, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { provision } from '../../../packages/sdk/test/stack/provision';
import { executeSampleProcess as execute, transportCode } from './docs-sample-process.mjs';
const root = resolve('../..'),
  web = resolve(root, 'apps/web'),
  sdk = resolve(root, 'packages/sdk'),
  orm = resolve(root, 'packages/orm-smoke');
const webRequire = createRequire(resolve(web, 'package.json')),
  matter = webRequire('gray-matter');
const scan = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? scan(resolve(dir, e.name))
      : e.name.endsWith('.mdx')
        ? [resolve(dir, e.name)]
        : [],
  );
const executable: any[] = [],
  illustrative: any[] = [];
for (const file of scan(resolve(root, 'docs-content'))) {
  const { content } = matter(readFileSync(file, 'utf8').replace(/\r\n/g, '\n'));
  for (const m of content.matchAll(/^```([^\s\n]+)([^\n]*)\n([\s\S]*?)^```/gm)) {
    const id = /verify=([\w-]+)/.exec(m[2])?.[1];
    const sample = {
      id,
      language: m[1],
      code: m[3],
      page: file.slice(root.length + 1).replaceAll('\\', '/'),
    };
    if (id) executable.push(sample);
    else
      illustrative.push({
        page: sample.page,
        language: sample.language,
        reason:
          'Application scaffolding or operator-dependent configuration; prerequisites are stated beside the sample.',
      });
  }
}
const { state, cleanup, query, connection, storageReadKey } = await provision();
let failed = 0;
const results: any[] = [];
try {
  const revealed = await connection();
  const certificate = resolve(root, 'infra/certs/pooler.crt');
  const s3 = await storageReadKey();
  const baseEnv = {
    ...process.env,
    SPERNIX_S3_ENDPOINT: s3.endpoint,
    SPERNIX_S3_REGION: s3.region,
    SPERNIX_S3_ACCESS_KEY_ID: s3.accessKeyId,
    SPERNIX_S3_SECRET_ACCESS_KEY: s3.secretAccessKey,
    SPERNIX_S3_BUCKET: s3.bucketName,
    SPERNIX_PROJECT_URL: state.gatewayUrl,
    SPERNIX_ANON_KEY: state.anonKey,
    SPERNIX_SERVICE_KEY: state.serviceKey,
    SPERNIX_USER_JWT: state.aliceToken,
    PRIVATE_BUCKET: state.privateBucket,
    PGSSLROOTCERT: certificate,
  };
  const sdkSamples = resolve(sdk, '.stack-build/docs-samples'),
    ormSamples = resolve(orm, '.stack-build/docs-samples');
  mkdirSync(sdkSamples, { recursive: true });
  mkdirSync(ormSamples, { recursive: true });
  copyFileSync(certificate, resolve(ormSamples, 'ca.pem'));
  const getUri = (mode: string) => {
    const uri = revealed.strings[mode]?.uri;
    if (!uri) throw new Error('Missing ' + mode + ' connection URL');
    return uri;
  };
  const sessionUri = getUri('session');
  await execute(
    process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm',
    ['exec', 'prisma', 'generate'],
    { ...baseEnv, DIRECT_URL: sessionUri },
    orm,
  );
  const run = async (sample: any, mode?: string) => {
    try {
      if (sample.language === 'sql') {
        await query(sample.code);
      } else if (sample.id.startsWith('orm-')) {
        const uri = new URL(getUri(mode!));
        uri.searchParams.set('sslmode', 'verify-full');
        uri.searchParams.set('sslrootcert', certificate);
        const env = { ...baseEnv, DATABASE_URL: uri.toString(), DIRECT_URL: sessionUri };
        if (sample.language === 'python') {
          const file = resolve(ormSamples, sample.id + '.py');
          writeFileSync(file, sample.code);
          const python =
            process.env.DOCS_PYTHON ??
            resolve(
              orm,
              '.stack-build/docs-venv',
              process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python',
            );
          await execute(python, [file], env, orm);
        } else if (sample.language === 'java') {
          const jar = resolve(ormSamples, 'postgresql-42.7.14.jar');
          if (!existsSync(jar)) {
            const response = await fetch(
              'https://repo.maven.apache.org/maven2/org/postgresql/postgresql/42.7.14/postgresql-42.7.14.jar',
            );
            if (!response.ok) throw new Error('JDBC driver download failed');
            writeFileSync(jar, Buffer.from(await response.arrayBuffer()));
          }
          writeFileSync(resolve(ormSamples, 'DocsJdbc.java'), sample.code);
          const host = process.platform === 'win32' ? 'host.docker.internal' : uri.hostname;
          const params = new URLSearchParams({
            user: decodeURIComponent(uri.username),
            password: decodeURIComponent(uri.password),
            sslmode: process.platform === 'win32' ? 'verify-ca' : 'verify-full',
            sslrootcert: '/samples/ca.pem',
          });
          const jdbc = `jdbc:postgresql://${host}:${uri.port}${uri.pathname}?${params}`;
          const args = [
            'run',
            '--rm',
            ...(process.platform === 'win32' ? [] : ['--network', 'host']),
            '--mount',
            `type=bind,source=${ormSamples},target=/samples,readonly`,
            '--env',
            'JDBC_DATABASE_URL',
            'eclipse-temurin:21-jdk@sha256:0a3f329821dcadf54b2a3033a15e2e9f007069a9db43d7f51897e6b80e726b07',
            'java',
            '-cp',
            '/samples/postgresql-42.7.14.jar',
            '/samples/DocsJdbc.java',
          ];
          await execute('docker', args, { ...env, JDBC_DATABASE_URL: jdbc }, orm);
        } else {
          const file = resolve(ormSamples, sample.id + '.mjs');
          writeFileSync(file, sample.code);
          await execute(process.execPath, [file], env, orm);
        }
      } else if (sample.id === 's3-python') {
        const file = resolve(ormSamples, sample.id + '.py');
        writeFileSync(file, sample.code);
        const python =
          process.env.DOCS_PYTHON ??
          resolve(
            orm,
            '.stack-build/docs-venv',
            process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python',
          );
        await execute(python, [file], baseEnv, orm);
      } else if (sample.id === 's3-javascript') {
        const dir = resolve(root, 'packages/storage/.stack-build/docs-samples');
        mkdirSync(dir, { recursive: true });
        const file = resolve(dir, sample.id + '.mjs');
        writeFileSync(file, sample.code);
        await execute(process.execPath, [file], baseEnv, dir);
      } else if (sample.language === 'bash') {
        const file = resolve(sdkSamples, sample.id + '.sh');
        writeFileSync(file, sample.code);
        const gitPath =
          process.platform === 'win32'
            ? String(spawnSync('where.exe', ['git'], { encoding: 'utf8' }).stdout)
                .trim()
                .split(/\r?\n/)[0]
            : '';
        const bash =
          process.platform === 'win32' ? resolve(dirname(gitPath!), '../bin/bash.exe') : 'bash';
        await execute(bash, [file.replaceAll('\\', '/')], baseEnv, sdk);
      } else {
        const file = resolve(sdkSamples, sample.id + '.mjs');
        writeFileSync(file, sample.code);
        await execute(process.execPath, [file], baseEnv, sdk);
      }
      results.push({
        id: sample.id,
        page: sample.page,
        mode: mode ?? 'gateway/platform',
        passed: true,
      });
      console.log(`PASS ${sample.id}${mode ? ' (' + mode + ')' : ''}`);
    } catch (error) {
      failed++;
      const code = transportCode(error);
      results.push({
        id: sample.id,
        page: sample.page,
        mode: mode ?? 'gateway/platform',
        passed: false,
        ...(code ? { errorCode: code } : {}),
      });
      console.log(
        `FAIL ${sample.id}${mode ? ' (' + mode + ')' : ''}: ${error instanceof Error ? error.message : 'Sample failed'}${code ? ' (' + code + ')' : ''}`,
      );
    }
  };
  for (const sample of executable) {
    if (sample.id.startsWith('orm-'))
      for (const mode of ['pooled', 'session']) await run(sample, mode);
    else await run(sample);
  }
  const output = {
    uniqueExecutableSamples: executable.length,
    executions: results.length,
    passed: results.length - failed,
    failed,
    results,
    illustrative,
  };
  writeFileSync(
    resolve(sdk, '.stack-build/docs-sample-results.json'),
    JSON.stringify(output, null, 2),
  );
  console.log(
    `Docs samples: ${executable.length} unique fences; ${results.length - failed}/${results.length} executions passed; ${illustrative.length} illustrative fences inventoried.`,
  );
} finally {
  await cleanup();
}
if (failed) process.exitCode = 1;
