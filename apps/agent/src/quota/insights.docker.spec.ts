import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { Test } from '@nestjs/testing';
import { AgentConfigModule } from '../config/config.module';
import { validateEnv } from '../config/env';
import { InstancesService } from '../instances/instances.service';
import { withClient } from '../instances/tenant';
import { seedProfileTables } from '../transfer/profile-fixtures';
import { QuotaModule } from './quota.module';
import { QuotaAgentService } from './quota.service';
const suite = process.env.RUN_DOCKER_TESTS === '1' ? describe : describe.skip;
suite.each(['SHARED_DATABASE', 'DEDICATED_CONTAINER'] as const)('storage insights (%s)', (kind) => {
  it('reports owned physical allocation and aggregate age candidates without row data, including while guarded', async () => {
    const m = await Test.createTestingModule({
      imports: [
        AgentConfigModule.forRoot(
          validateEnv({
            ...parseEnv(readFileSync('.env', 'utf8')),
            ...process.env,
            NODE_ENV: 'test',
          }),
        ),
        QuotaModule,
      ],
    }).compile();
    const instances = m.get(InstancesService),
      quota = m.get(QuotaAgentService),
      id = randomUUID(),
      suffix = randomBytes(5).toString('hex');
    const spec = {
      kind,
      postgresVersion: '17' as const,
      databaseName: 'spx_ins_' + suffix,
      roleName: 'spx_ins_r_' + suffix,
      password: randomBytes(24).toString('base64url'),
      cpuLimit: 1,
      memoryLimitMb: 512,
      maxConnections: 20,
    };
    try {
      await instances.ensure(id, spec);
      const b = await instances.backendOf(id);
      await withClient(
        { port: b.port, password: b.adminPassword, database: b.databaseName },
        async (c) => {
          await c.query('CREATE TABLE admin_private(id int PRIMARY KEY)');
          await seedProfileTables(
            c,
            spec.roleName,
            `CREATE TABLE events(id int PRIMARY KEY,at timestamptz,label text);
          CREATE INDEX events_label_idx ON events(label);CREATE UNIQUE INDEX events_unique_idx ON events(id,label);
          INSERT INTO events SELECT g,now()-interval '120 days','DO_NOT_EXPOSE_PRIVATE_ROW_'||g FROM generate_series(1,100)g;
          CREATE TABLE partitioned(id int,at date) PARTITION BY RANGE(at);
          CREATE TABLE partition_old PARTITION OF partitioned FOR VALUES FROM ('2020-01-01') TO ('2021-01-01');
          INSERT INTO partitioned SELECT g,'2020-02-01'::date FROM generate_series(1,10)g; ANALYZE events;ANALYZE partitioned;`,
          );
        },
      );
      const d = await quota.insights(id),
        t = d.tables.find((t) => t.table === 'events')!;
      expect(t.totalBytes).toBeGreaterThan(0);
      expect(t.dataBytes + t.indexBytes + t.toastBytes).toBeLessThanOrEqual(t.totalBytes);
      expect(d.tables.some((t) => t.table === 'admin_private' || t.table === 'partition_old')).toBe(
        false,
      );
      expect(d.tables.find((t) => t.table === 'partitioned')!.totalBytes).toBeGreaterThan(0);
      expect(t.unusedIndexes.map((i) => i.name)).toContain('events_label_idx');
      expect(t.unusedIndexes.map((i) => i.name)).not.toContain('events_unique_idx');
      expect(
        d.suggestions.find((s) => s.table === 'events' && s.olderThanDays === 90),
      ).toMatchObject({ estimatedRows: 100, share: 1, sampledRows: 100 });
      expect(JSON.stringify(d)).not.toContain('DO_NOT_EXPOSE_PRIVATE_ROW');
      await quota.enforce(id, true);
      expect((await quota.insights(id)).tables.find((t) => t.table === 'events')).toBeTruthy();
    } finally {
      await quota.enforce(id, false).catch(() => undefined);
      await instances.remove(id).catch(() => undefined);
      await m.close();
    }
  }, 120000);
});
