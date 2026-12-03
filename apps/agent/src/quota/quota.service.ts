import { Injectable } from '@nestjs/common';
import { escapeIdentifier as qi } from 'pg';
import { InstancesService } from '../instances/instances.service';
import { withClient, ownerRoleName } from '../instances/tenant';
import { AgentError } from '../common/agent-error';
import { privilegeGuard } from './privilege-guard';
import { storageInventory } from './insights';
@Injectable()
export class QuotaAgentService {
  constructor(private readonly instances: InstancesService) {}
  async insights(id: string) {
    const b = await this.instances.backendOf(id);
    return withClient({ port: b.port, password: b.adminPassword, database: b.databaseName }, (c) =>
      storageInventory(c, [b.roleName, ownerRoleName(b.roleName)]),
    );
  }
  async usage(id: string) {
    const b = await this.instances.backendOf(id);
    return withClient(
      { port: b.port, password: b.adminPassword, database: b.databaseName },
      async (c) => {
        const r = await c.query(
          `SELECT pg_database_size(current_database())::text AS bytes, EXISTS(SELECT 1 FROM pg_db_role_setting WHERE setdatabase=(SELECT oid FROM pg_database WHERE datname=current_database()) AND setrole=0 AND 'default_transaction_read_only=on'=ANY(setconfig)) AS "readOnly"`,
        );
        const exists = await c.query(
          "SELECT to_regclass('spernix_quota.state') IS NOT NULL AS present",
        );
        const guarded = exists.rows[0]?.present
          ? Boolean((await c.query('SELECT 1 FROM spernix_quota.state WHERE id=true')).rowCount)
          : false;
        return {
          databaseBytes: Number(r.rows[0].bytes),
          readOnly: Boolean(r.rows[0].readOnly),
          guarded,
        };
      },
    );
  }
  async enforce(id: string, readOnly: boolean) {
    const b = await this.instances.backendOf(id);
    const connection = { port: b.port, password: b.adminPassword, database: b.databaseName };
    // Defaults apply only to new sessions. End tenant and connector sessions, never admin workers.
    const terminate = () =>
      withClient({ port: b.port, password: b.adminPassword }, (c) =>
        c.query(
          'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=$1 AND usename<>current_user AND pid<>pg_backend_pid()',
          [b.databaseName],
        ),
      );
    await terminate();
    await withClient(connection, (c) => privilegeGuard(c, b.databaseName, b.roleName, readOnly));
    await terminate();
    return { readOnly, guarded: readOnly };
  }
  async freeSpace(
    id: string,
    input: {
      schema: string;
      table: string;
      action: 'vacuum' | 'truncate' | 'drop';
      confirmName?: string;
    },
  ) {
    const b = await this.instances.backendOf(id);
    return withClient(
      { port: b.port, password: b.adminPassword, database: b.databaseName },
      async (c) => {
        const known = await c.query(
          `SELECT 1 FROM pg_class t JOIN pg_namespace n ON n.oid=t.relnamespace WHERE n.nspname=$1 AND t.relname=$2 AND t.relkind IN ('r','p') AND pg_get_userbyid(t.relowner)=ANY($3::text[]) AND n.nspname NOT LIKE 'pg_%' AND n.nspname NOT IN ('information_schema','spernix_transfer','spernix_quota')`,
          [input.schema, input.table, [b.roleName, ownerRoleName(b.roleName)]],
        );
        if (!known.rowCount) throw AgentError.notFound('Table not found');
        if (input.action !== 'vacuum' && input.confirmName !== input.table)
          throw AgentError.badRequest('Type the exact table name to confirm');
        await c.query('SET default_transaction_read_only=off');
        await c.query('SET lock_timeout=5000');
        const target = qi(input.schema) + '.' + qi(input.table);
        await c.query(
          input.action === 'vacuum'
            ? `VACUUM (ANALYZE) ${target}`
            : input.action === 'truncate'
              ? `TRUNCATE TABLE ${target}`
              : `DROP TABLE ${target}`,
        );
        return {
          databaseBytes: Number(
            (await c.query('SELECT pg_database_size(current_database())::text AS bytes')).rows[0]
              .bytes,
          ),
          action: input.action,
        };
      },
    );
  }
}
