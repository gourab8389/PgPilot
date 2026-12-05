import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { performance } from 'node:perf_hooks';
import { Test } from '@nestjs/testing';
import { Client } from 'pg';
import type { AgentInstanceSpec, EditorSession } from '@pg-pilot/types';
import { AgentConfigModule } from '../config/config.module';
import { validateEnv } from '../config/env';
import { InstancesModule } from '../instances/instances.module';
import { InstancesService } from '../instances/instances.service';
import { ADMIN_ROLE } from '../instances/tenant';
import { QueryModule } from '../query/query.module';
import { QueryService } from '../query/query.service';
import { importRows } from '../tables/import';
import { page } from '../tables/rows';
import { seedProfileTables } from './profile-fixtures';
import { observeClient, type Profile } from './profile-observer';
const suite =
  process.env.RUN_DOCKER_TESTS === '1' && process.env.RUN_PERFORMANCE_PROFILE === '1'
    ? describe
    : describe.skip;
suite.each(['SHARED_DATABASE', 'DEDICATED_CONTAINER'] as const)(
  'import timing breakdown (%s)',
  (kind) => {
    it('profiles real 500000-row import and raw-text protocol reads', async () => {
      const module = await Test.createTestingModule({
        imports: [
          AgentConfigModule.forRoot(
            validateEnv({
              ...parseEnv(readFileSync('.env', 'utf8')),
              ...process.env,
              NODE_ENV: 'test',
            }),
          ),
          InstancesModule,
          QueryModule,
        ],
      }).compile();
      const instances = module.get(InstancesService),
        query = module.get(QueryService),
        id = randomUUID(),
        suffix = randomBytes(5).toString('hex');
      const spec: AgentInstanceSpec = {
        kind,
        postgresVersion: '17',
        databaseName: 'spx_ip_' + suffix,
        roleName: 'spx_ip_' + suffix,
        password: randomBytes(24).toString('base64url'),
        cpuLimit: 1,
        memoryLimitMb: 512,
        maxConnections: 20,
      };
      const session = (mode: 'read' | 'write' = 'write'): EditorSession => ({
        queryId: randomUUID(),
        mode,
        timeoutMs: 60000,
        maxRows: 10000,
        maxBytes: 5 * 1024 ** 2,
        database: spec.databaseName,
        role: spec.roleName,
        password: spec.password,
      });
      try {
        await instances.ensure(id, spec);
        const b = await instances.backendOf(id);
        const c = new Client({
          host: '127.0.0.1',
          port: b.port,
          database: b.databaseName,
          user: ADMIN_ROLE,
          password: b.adminPassword,
        });
        c.on('error', () => undefined);
        await c.connect();
        try {
          await seedProfileTables(
            c,
            spec.roleName,
            "CREATE TABLE million_rows(id integer PRIMARY KEY,v text);INSERT INTO million_rows SELECT g,'item-'||g FROM generate_series(1,1000000)g;ANALYZE million_rows;CREATE TABLE large_import(id integer PRIMARY KEY,v text)",
          );
        } finally {
          await c.end();
        }
        const firstSQL: Profile = {},
          importSQL: Profile = {};
        let started = performance.now();
        const first = await query.structured(id, session('read'), (ctx) => {
          observeClient(ctx.client, firstSQL, {});
          return page(ctx, { schema: 'public', table: 'million_rows', limit: 100 });
        });
        const firstPageMs = Math.round(performance.now() - started);
        expect(first.rows).toHaveLength(100);
        expect(Object.values(firstSQL).reduce((n,p)=>n+p.calls,0)).toBeGreaterThanOrEqual(2);
        let bytes = 5;
        for (let n = 1; n <= 500000; n++) bytes += String(n).length + 50;
        const value = 'x'.repeat(48);
        async function* data() {
          yield Buffer.from('id,v\n');
          for (let n = 1; n <= 500000;) {
            let chunk = '';
            for (let k = 0; k < 1000 && n <= 500000; k++, n++) chunk += `${n},${value}\n`;
            yield Buffer.from(chunk);
          }
        }
        global.gc?.();
        const baseline = process.memoryUsage().rss,
          rss: number[] = [];
        const sampler = setInterval(() => rss.push(process.memoryUsage().rss), 100);
        started = performance.now();
        let result;
        try {
          result = await query.structured(id, session(), (ctx) => {
            observeClient(ctx.client, importSQL, {});
            return importRows(
              ctx,
              {
                schema: 'public',
                table: 'large_import',
                format: 'csv',
                mapping: { id: 'id', v: 'v' },
                conflict: 'insert',
                bytes,
              },
              data(),
              false,
            );
          });
        } finally {
          clearInterval(sampler);
          rss.push(process.memoryUsage().rss);
        }
        const importMs = Math.round(performance.now() - started);
        expect(result.applied).toBe(500000);
        expect(importSQL.validation?.calls).toBe(1);
        const output = {
          phase: process.env.PROFILE_PHASE ?? 'before',
          tier: kind,
          firstPageMs,
          firstSQL,
          importRows: 500000,
          importBytes: bytes,
          importMs,
          importMiBPerSecond: Math.round((bytes / 1024 ** 2 / (importMs / 1000)) * 100) / 100,
          importSQL,
          rssBaselineMiB: baseline / 1024 ** 2,
          rssPeakMiB: Math.max(baseline, ...rss) / 1024 ** 2,
          rssSamplesMiB: rss.map((n) => n / 1024 ** 2),
        };
        writeFileSync(
          join(tmpdir(), `spernix-import-profile-${output.phase}-${kind}.json`),
          JSON.stringify(output, null, 2),
          'utf8',
        );
        console.log(
          'Import profile',
          JSON.stringify({
            phase: output.phase,
            tier: kind,
            firstPageMs,
            importMs,
            MiBPerSecond: output.importMiBPerSecond,
          }),
        );
      } finally {
        await instances.remove(id).catch(() => undefined);
        await module.close();
      }
    }, 300000);
  },
);
