import { Inject, Injectable } from '@nestjs/common';
import { Client } from 'pg';
import { PassThrough } from 'node:stream';
import { AGENT_ENV, type AgentEnv } from '../config/env';
import { InstancesService } from '../instances/instances.service';
import { ADMIN_ROLE, ownerRoleName, withClient } from '../instances/tenant';
import { HelperService } from '../backup/helper.service';
import { AgentError } from '../common/agent-error';
import { TransferEngine } from './engine';
@Injectable()
export class TransferAgentService {
  readonly engine: TransferEngine;
  constructor(
    private readonly instances: InstancesService,
    private readonly helpers: HelperService,
    @Inject(AGENT_ENV) readonly env: AgentEnv,
  ) {
    this.engine = new TransferEngine(
      (id, name) => this.connect(id, name),
      (a, b, id, signal) => this.clone(a, b, id, signal),
      env.TRANSFER_MAX_DURATION_MS,
    );
  }
  private async connect(id: string, name = 'spx-transfer-control') {
    const b = await this.instances.backendOf(id);
    const c = new Client({
      host: '127.0.0.1',
      port: b.port,
      database: b.databaseName,
      user: ADMIN_ROLE,
      password: b.adminPassword,
      application_name: name,
      connectionTimeoutMillis: 10000,
      statement_timeout: this.env.TRANSFER_MAX_DURATION_MS,
      lock_timeout: 15000,
      options: '-c default_transaction_read_only=off -c timezone=UTC -c datestyle=ISO,YMD',
    });
    c.on('error', () => undefined);
    await c.connect();
    return c;
  }
  private async clone(source: string, target: string, id: string, signal: AbortSignal) {
    const [a, b] = await Promise.all([
      this.instances.backendOf(source),
      this.instances.backendOf(target),
    ]);
    if (a.version !== b.version)
      throw AgentError.conflict('Schema cloning currently requires matching Postgres versions');
    const c = await this.connect(target);
    try {
      const exists = await c.query(
        "SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname NOT IN ('pg_catalog','information_schema','spernix_transfer','spernix_quota') AND n.nspname NOT LIKE 'pg_%' AND c.relkind IN ('r','p','v','m','S','f')",
      );
      if (exists.rows[0].n) throw AgentError.conflict('Schema cloning requires a new empty target');
    } finally {
      await c.end();
    }
    const owner = ownerRoleName(b.roleName);
    await withClient(
      { port: b.port, password: b.adminPassword, database: b.databaseName },
      (client) =>
        client.query(
          "UPDATE pg_extension SET extowner=(SELECT oid FROM pg_roles WHERE rolname=$1) WHERE extname='plpgsql'",
          [owner],
        ),
    );
    const stream = new PassThrough({ highWaterMark: 256 * 1024 });
    stream.on('error', () => undefined);
    const abort = new AbortController();
    const stop = () => {
      abort.abort();
      stream.destroy();
    };
    signal.addEventListener('abort', stop, { once: true });
    const common = (host: string, database: string) => [
      '--host',
      host,
      '--port',
      '5432',
      '--username',
      ADMIN_ROLE,
      '--dbname',
      database,
    ];
    try {
      const dump = this.helpers
        .run({
          version: a.version,
          program: 'pg_dump',
          args: [
            ...common(a.containerName, a.databaseName),
            '--schema-only',
            '--format=custom',
            '--no-owner',
            '--no-acl',
            '--exclude-schema=spernix_transfer',
            '--exclude-schema=spernix_quota',
            '--lock-wait-timeout=15000',
          ],
          env: { PGPASSWORD: a.adminPassword, PGCONNECT_TIMEOUT: '10' },
          operationId: 'transfer-schema-' + id,
          stdout: stream,
          signal: abort.signal,
        })
        .then((result) => {
          if (result.exitCode) {
            stop();
            throw AgentError.failed('Source schema dump failed');
          }
          stream.end();
          return result;
        });
      const restore = this.helpers
        .run({
          version: b.version,
          program: 'pg_restore',
          args: [
            ...common(b.containerName, b.databaseName),
            '--no-owner',
            '--no-acl',
            '--exit-on-error',
            '--single-transaction',
            '--role',
            owner,
          ],
          env: { PGPASSWORD: b.adminPassword, PGCONNECT_TIMEOUT: '10' },
          operationId: 'transfer-schema-target-' + id,
          stdin: stream,
          signal: abort.signal,
        })
        .then((result) => {
          if (result.exitCode) {
            stop();
            throw AgentError.failed('Target schema restore failed');
          }
          return result;
        });
      await Promise.all([dump, restore]);
    } finally {
      signal.removeEventListener('abort', stop);
      stop();
    }
  }
}
