import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  createDecryptStream,
  createEncryptStream,
  createHashStream,
  IntegrityError,
} from '@pg-pilot/storage';
import type {
  AgentBackupRequest,
  AgentExportRequest,
  AgentOperation,
  AgentRestoreRequest,
} from '@pg-pilot/types';
import { Client, escapeIdentifier } from 'pg';
import { to as copyTo } from 'pg-copy-streams';
import { PassThrough, Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { pipeline as pipelineWithCallback } from 'node:stream';
import { ZipFile } from 'yazl';
import { AgentError } from '../common/agent-error';
import { AGENT_ENV, type AgentEnv } from '../config/env';
import type { BackendInfo } from '../instances/backend-info';
import { InstancesService } from '../instances/instances.service';
import { ADMIN_ROLE, ownerRoleName, withClient } from '../instances/tenant';
import { HelperService } from './helper.service';
import { OperationsService } from './operations.service';
import { StorageService } from './storage.service';

const INTERNAL_PORT = '5432';
/** What the restore tools say when their input stopped short (or said nothing at all). */
const TRANSIENT_INPUT =
  /^$|does not appear to be a valid archive|input file is too short|could not read from input|unexpected end of file|read only d+ of d+ bytes/i;
const NON_SYSTEM = `n.nspname NOT IN ('pg_catalog', 'information_schema', 'spernix_transfer', 'spernix_quota') AND n.nspname NOT LIKE 'pg\\_toast%' AND n.nspname NOT LIKE 'pg\\_temp\\_%'`;

/**
 * Keeps the useful first lines of a tool's stderr and drops everything that can carry row data
 * (DETAIL, CONTEXT, the offending statement). Never log or return raw tool output.
 */
export function sanitizeToolError(stderr: string, tool: string): string {
  const lines = stderr
    .split('\n')
    .map((line) => line.trim())
    .filter(
      (line) =>
        line.length > 0 &&
        !/^(DETAIL|CONTEXT|HINT|LINE \d+|Command was|STATEMENT):?/i.test(line) &&
        !/^\s*\^/.test(line),
    )
    .slice(0, 3);
  const text = lines.join(' ').slice(0, 400);
  return text || `${tool} failed`;
}

/** Orchestrates pg_dump, pg_restore and exports. Nothing here logs data or credentials. */
@Injectable()
export class BackupService {
  private readonly logger = new Logger(BackupService.name);

  constructor(
    private readonly instances: InstancesService,
    private readonly helpers: HelperService,
    private readonly operations: OperationsService,
    private readonly storage: StorageService,
    @Inject(AGENT_ENV) private readonly env: AgentEnv,
  ) {}

  status(operationId: string): AgentOperation {
    const operation = this.operations.get(operationId);
    if (!operation) throw AgentError.notFound('Operation not found');
    return {
      id: operation.id,
      kind: operation.kind,
      status: operation.status,
      progress: operation.progress,
      sizeBytes: operation.sizeBytes,
      checksumSha256: operation.checksumSha256,
      encryptionKeyId: operation.encryptionKeyId,
      error: operation.error,
      errorCode: operation.errorCode,
    };
  }

  // --- backup ----------------------------------------------------------------------------------

  async startBackup(instanceId: string, request: AgentBackupRequest): Promise<AgentOperation> {
    const backend = await this.instances.backendOf(instanceId);
    this.operations.begin(request.backupId, 'backup', instanceId, this.env.BACKUP_MAX_PER_NODE);
    void this.runBackup(backend, request).catch(() =>
      this.operations.fail(request.backupId, 'The backup failed unexpectedly'),
    );
    return this.status(request.backupId);
  }

  private async runBackup(backend: BackendInfo, request: AgentBackupRequest): Promise<void> {
    const id = request.backupId;
    const { store, masters } = this.storage;
    const dumpOut = new PassThrough({ highWaterMark: 1024 * 1024 });
    const encrypt = createEncryptStream(masters);
    const hash = createHashStream();
    // Errors anywhere (the dump failing, the encryptor) destroy every stream, which fails the upload.
    pipelineWithCallback(dumpOut, encrypt, hash, () => undefined);
    const putting = store.put(request.uploadTarget.key, hash);
    void putting.catch(() => undefined);

    const ticker = setInterval(() => {
      this.operations.progress(id, `Backing up… ${Math.round(hash.bytes() / 1048576)} MB written`);
    }, 1000);
    try {
      this.operations.progress(id, 'Dumping the database');
      const result = await this.helpers.run({
        version: backend.version,
        program: 'pg_dump',
        args: [
          '--host',
          backend.containerName,
          '--port',
          INTERNAL_PORT,
          '--username',
          ADMIN_ROLE,
          '--dbname',
          backend.databaseName,
          `--format=${request.format === 'CUSTOM' ? 'custom' : 'plain'}`,
          '--no-owner',
          '--no-acl',
          '--exclude-schema=spernix_transfer',
          '--exclude-schema=spernix_quota',
          '--lock-wait-timeout=30000',
          ...(request.type === 'SCHEMA_ONLY' ? ['--schema-only'] : []),
        ],
        env: { PGPASSWORD: backend.adminPassword, PGCONNECT_TIMEOUT: '15' },
        operationId: id,
        stdout: dumpOut,
      });
      if (result.exitCode !== 0) {
        dumpOut.destroy(new Error('pg_dump failed'));
        await putting.catch(() => undefined);
        this.operations.fail(id, sanitizeToolError(result.stderr, 'pg_dump'));
        return;
      }
      dumpOut.end(); // only now: the dump ended with exit code 0
      this.operations.progress(id, 'Finishing the upload');
      await putting;
      this.operations.complete(id, {
        sizeBytes: hash.bytes(),
        checksumSha256: hash.digest(),
        encryptionKeyId: encrypt.keyId,
      });
    } catch (error) {
      dumpOut.destroy();
      await putting.catch(() => undefined);
      this.logger.warn(`Backup ${id} failed: ${(error as Error).name}`);
      this.operations.fail(id, 'The backup could not be stored');
    } finally {
      clearInterval(ticker);
    }
  }

  // --- restore ---------------------------------------------------------------------------------

  async startRestore(instanceId: string, request: AgentRestoreRequest): Promise<AgentOperation> {
    if (request.targetInstance !== instanceId) {
      throw AgentError.badRequest('targetInstance must be the instance in the path');
    }
    const backend = await this.instances.backendOf(instanceId);
    await this.assertEmpty(backend);
    const id = `restore-${instanceId}`;
    this.operations.begin(id, 'restore', instanceId, this.env.BACKUP_MAX_PER_NODE);
    void this.runRestore(id, backend, request).catch(() =>
      this.operations.fail(id, 'The restore failed unexpectedly'),
    );
    return this.status(id);
  }

  /** A restore only ever fills a database that nobody has put anything into. */
  private async assertEmpty(backend: BackendInfo): Promise<void> {
    const rows = await withClient(
      { port: backend.port, password: backend.adminPassword, database: backend.databaseName },
      (client) =>
        client.query<{ n: number }>(
          `SELECT (
             (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
               WHERE ${NON_SYSTEM} AND c.relkind IN ('r','p','v','m','S','f'))
           + (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE ${NON_SYSTEM})
           + (SELECT count(*) FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
               WHERE ${NON_SYSTEM} AND t.typtype IN ('e','d'))
           )::int AS n`,
        ),
    );
    if ((rows.rows[0]?.n ?? 1) > 0) {
      throw AgentError.conflict(
        'The target database already contains data. Restore only fills an empty project.',
      );
    }
  }

  private async runRestore(
    id: string,
    backend: BackendInfo,
    request: AgentRestoreRequest,
  ): Promise<void> {
    const { store, masters } = this.storage;
    try {
      // Pass 1: the stored bytes must match the checksum recorded when they were written.
      this.operations.progress(id, 'Verifying the backup file');
      const verify = createHashStream();
      await pipeline(await store.get(request.downloadFrom.key), verify, async (source) => {
        for await (const chunk of source) void chunk;
      });
      if (verify.digest() !== request.downloadFrom.checksumSha256) {
        this.operations.fail(id, 'The backup file failed its integrity check', 'integrity');
        return;
      }

      // Pass 2: decrypt as a stream straight into the restore tool.
      this.operations.progress(id, 'Restoring the data');
      const owner = ownerRoleName(backend.roleName);
      await withClient(
        { port: backend.port, password: backend.adminPassword, database: backend.databaseName },
        // plpgsql is created with the database; the dump comments on it, which needs its owner.
        // (ALTER EXTENSION has no OWNER TO, so the catalog row is updated directly as superuser.)
        (client) =>
          client.query(
            "UPDATE pg_extension SET extowner = (SELECT oid FROM pg_roles WHERE rolname = $1) WHERE extname = 'plpgsql'",
            [owner],
          ),
      );
      for (let attempt = 1; ; attempt++) {
        const decrypt = createDecryptStream(masters);
        const body = await store.get(request.downloadFrom.key);
        let decryptError = null as Error | null;
        const source = pipelineWithCallback(body, decrypt, (error) => {
          if (error) decryptError = error;
        });

        const common = [
          '--host',
          backend.containerName,
          '--port',
          INTERNAL_PORT,
          '--username',
          ADMIN_ROLE,
          '--dbname',
          backend.databaseName,
        ];
        const result = await this.helpers.run({
          version: backend.version,
          program: request.format === 'CUSTOM' ? 'pg_restore' : 'psql',
          args:
            request.format === 'CUSTOM'
              ? [
                  ...common,
                  '--no-owner',
                  '--no-acl',
                  `--role=${owner}`,
                  '--exit-on-error',
                  '--single-transaction',
                ]
              : [
                  ...common,
                  '--set',
                  'ON_ERROR_STOP=1',
                  '--single-transaction',
                  '--quiet',
                  '--file=-',
                ],
          env: {
            PGPASSWORD: backend.adminPassword,
            PGCONNECT_TIMEOUT: '15',
            ...(request.format === 'SQL' ? { PGOPTIONS: `-c role=${owner}` } : {}),
          },
          operationId: id,
          stdin: source,
        });
        if (decryptError || result.exitCode !== 0) {
          const integrity = decryptError instanceof IntegrityError;
          // Nothing was committed (one transaction), so a read that broke off is simply retried.
          const brokenRead = !integrity && !decryptError && TRANSIENT_INPUT.test(result.stderr);
          // A storage read that broke off leaves the target untouched (one transaction): try again.
          if ((brokenRead || (decryptError && !integrity)) && attempt < 3) {
            this.operations.progress(id, 'Retrying after a storage read error');
            continue;
          }
          this.operations.fail(
            id,
            integrity
              ? 'The backup file failed its integrity check'
              : sanitizeToolError(
                  result.stderr,
                  request.format === 'CUSTOM' ? 'pg_restore' : 'psql',
                ),
            integrity ? 'integrity' : undefined,
          );
          return;
        }
        break;
      }
      this.operations.complete(id, {});
    } catch (error) {
      this.logger.warn(
        `Restore ${id} failed: ${(error as Error).name}: ${(error as Error).message.slice(0, 200)}`,
      );
      const integrity = error instanceof IntegrityError;
      this.operations.fail(
        id,
        integrity ? 'The backup file failed its integrity check' : 'The backup could not be read',
        integrity ? 'integrity' : undefined,
      );
    }
  }

  // --- export ----------------------------------------------------------------------------------

  async startExport(instanceId: string, request: AgentExportRequest): Promise<AgentOperation> {
    const backend = await this.instances.backendOf(instanceId);
    this.operations.begin(request.exportId, 'export', instanceId, this.env.BACKUP_MAX_PER_NODE);
    void this.runExport(backend, request).catch(() =>
      this.operations.fail(request.exportId, 'The export failed unexpectedly'),
    );
    return this.status(request.exportId);
  }

  private async runExport(backend: BackendInfo, request: AgentExportRequest): Promise<void> {
    const id = request.exportId;
    const { store, masters } = this.storage;
    const client = new Client({
      host: '127.0.0.1',
      port: backend.port,
      user: ADMIN_ROLE,
      password: backend.adminPassword,
      database: backend.databaseName,
      connectionTimeoutMillis: 5000,
    });
    client.on('error', () => undefined);
    let failed: { message: string; code?: string } | null = null;
    try {
      await client.connect();
      // One snapshot for every table: the export is a single point in time.
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      await client.query(`SET LOCAL ROLE ${escapeIdentifier(ownerRoleName(backend.roleName))}`);
      const catalog = await client.query<{ schema: string; name: string }>(
        `SELECT n.nspname AS schema, c.relname AS name
           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE ${NON_SYSTEM} AND c.relkind IN ('r','p') ORDER BY 1, 2`,
      );
      const known = new Map(catalog.rows.map((row) => [`${row.schema}.${row.name}`, row]));
      const selected = request.tables.length
        ? request.tables.map((name) => {
            const table = known.get(name);
            if (!table) throw AgentError.badRequest('Unknown table in the export');
            return table;
          })
        : catalog.rows;

      const report = (message: string) => this.operations.progress(id, message);
      const csv = request.kind === 'CSV_ZIP';
      const zip = new ZipFile();
      const used = new Set<string>();
      const entryName = (schema: string, name: string): string => {
        let base = `${schema}.${name}`.replace(/[^A-Za-z0-9._-]/g, '_');
        while (used.has(base)) base += '_';
        used.add(base);
        return `${base}.${csv ? 'csv' : 'jsonl'}`;
      };
      selected.forEach((table, index) => {
        const qualified = `${escapeIdentifier(table.schema)}.${escapeIdentifier(table.name)}`;
        const label = `${table.schema}.${table.name}`;
        const source = csv ? csvSource(client, qualified) : jsonLinesSource(client, qualified);
        const tracked = Readable.from(
          (async function* () {
            report(`Exporting ${index + 1} of ${selected.length}: ${label}`);
            for await (const chunk of source) yield chunk as Buffer;
          })(),
        );
        zip.addReadStream(tracked, entryName(table.schema, table.name), { compress: true });
      });
      if (selected.length === 0) zip.addBuffer(Buffer.from('No tables.\n'), 'README.txt');
      zip.end();

      let total = 0;
      const limit = this.env.EXPORT_MAX_BYTES;
      const counter = new Transform({
        transform(chunk: Buffer, _enc, callback) {
          total += chunk.length;
          if (total > limit) return callback(new ExportTooLarge());
          callback(null, chunk);
        },
      });
      const encrypt = createEncryptStream(masters);
      const hash = createHashStream();
      pipelineWithCallback(zip.outputStream, counter, encrypt, hash, () => undefined);
      await store.put(request.uploadTarget.key, hash);
      this.operations.complete(id, {
        sizeBytes: hash.bytes(),
        checksumSha256: hash.digest(),
        encryptionKeyId: encrypt.keyId,
      });
    } catch (error) {
      failed =
        error instanceof ExportTooLarge
          ? {
              message: `The export is larger than the ${Math.round(this.env.EXPORT_MAX_BYTES / 1048576)} MB limit`,
              code: 'too_large',
            }
          : error instanceof AgentError
            ? { message: error.message }
            : { message: 'The export could not be created' };
      this.logger.warn(`Export ${id} failed: ${(error as Error).name}`);
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      await client.end().catch(() => undefined);
    }
    if (failed) this.operations.fail(id, failed.message, failed.code);
  }
}

class ExportTooLarge extends Error {
  constructor() {
    super('export too large');
    this.name = 'ExportTooLarge';
  }
}

/** COPY ... TO STDOUT as CSV with a header row. */
function csvSource(client: Client, qualified: string): Readable {
  return Readable.from(
    (async function* () {
      const stream = client.query(
        copyTo(`COPY (SELECT * FROM ${qualified}) TO STDOUT WITH (FORMAT csv, HEADER true)`),
      );
      for await (const chunk of stream) yield chunk as Buffer;
    })(),
  );
}

/** One JSON object per line, through a cursor so memory stays bounded. */
function jsonLinesSource(client: Client, qualified: string): Readable {
  return Readable.from(
    (async function* () {
      const cursor = `export_${Math.random().toString(36).slice(2, 10)}`;
      await client.query(
        `DECLARE ${cursor} NO SCROLL CURSOR FOR SELECT row_to_json(t)::text AS line FROM ${qualified} t`,
      );
      for (;;) {
        const batch = await client.query<{ line: string }>(`FETCH 500 FROM ${cursor}`);
        if (batch.rows.length === 0) break;
        yield Buffer.from(batch.rows.map((row) => `${row.line}\n`).join(''));
      }
      await client.query(`CLOSE ${cursor}`);
    })(),
  );
}
