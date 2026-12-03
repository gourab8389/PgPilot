import { escapeIdentifier as qi, escapeLiteral as ql, type Client } from 'pg';
import { ownerRoleName } from '../instances/tenant';

interface Undo {
  sql: string;
  oid?: number;
  catalog?: string;
}
interface Grant {
  grantee: number;
  grantor: number;
  privilege_type: string;
  is_grantable: boolean;
}
interface ObjectAcl {
  oid: number;
  catalog: string;
  target: string;
  acl: Grant[];
  column?: string;
  cleanup?: boolean;
}
const NS = 'spernix_quota';
const guarded = (n: string) =>
  n !== NS && n !== 'spernix_transfer' && n !== 'information_schema' && !n.startsWith('pg_');

/** Only the agent's admin can read the journal or run this operation. No row values are stored. */
export async function privilegeGuard(c: Client, database: string, login: string, enabled: boolean) {
  await c.query('SET default_transaction_read_only=off');
  await c.query('BEGIN');
  try {
    await c.query(
      "SELECT pg_advisory_xact_lock(hashtextextended('spernix-quota:' || current_database(),0))",
    );
    const reserved = await c.query<{ trusted: boolean }>(
      'SELECT pg_get_userbyid(nspowner)=current_user AS trusted FROM pg_namespace WHERE nspname=$1',
      [NS],
    );
    if (reserved.rows[0] && !reserved.rows[0].trusted)
      throw new Error('Quota namespace is not owned by the agent administrator');
    await c.query(
      `CREATE SCHEMA IF NOT EXISTS ${NS}; REVOKE ALL ON SCHEMA ${NS} FROM PUBLIC; CREATE TABLE IF NOT EXISTS ${NS}.state(id boolean PRIMARY KEY DEFAULT true CHECK(id),undo jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now()); REVOKE ALL ON ALL TABLES IN SCHEMA ${NS} FROM PUBLIC`,
    );
    const state = await c.query<{ undo: Undo[] }>(
      `SELECT undo FROM ${NS}.state WHERE id=true FOR UPDATE`,
    );
    if (enabled && state.rowCount) {
      await c.query('COMMIT');
      return;
    }
    if (!enabled) {
      for (const item of state.rows[0]?.undo ?? []) {
        if (item.oid && item.catalog) {
          const exists = await c.query(`SELECT 1 FROM ${item.catalog} WHERE oid=$1`, [item.oid]);
          if (!exists.rowCount) continue;
        }
        await c.query(item.sql);
      }
      // Legacy soft guards have no journal. Remove their database default on first lift.
      if (!state.rowCount)
        await c.query(`ALTER DATABASE ${qi(database)} RESET default_transaction_read_only`);
      await c.query(`DELETE FROM ${NS}.state`);
      await c.query('COMMIT');
      return;
    }
    const undo: Undo[] = [];
    const run = async (sql: string, restore: string, object?: { oid: number; catalog: string }) => {
      undo.unshift({ sql: restore, ...object });
      await c.query(sql);
    };
    const roleRows = await c.query<{ oid: number; rolname: string }>(
      'SELECT oid,rolname FROM pg_roles WHERE rolname=ANY($1::text[])',
      [
        [
          login,
          ownerRoleName(login),
          `${login}_anon`,
          `${login}_auth`,
          `${login}_svc`,
          `${login}_pgrst`,
        ],
      ],
    );
    const roles = new Map(roleRows.rows.map((r) => [r.oid, r.rolname]));
    const names = await c.query<{ oid: number; rolname: string }>(
      'SELECT oid,rolname FROM pg_roles',
    );
    const allRoles = new Map(names.rows.map((r) => [r.oid, r.rolname]));
    const who = (oid: number) => (oid === 0 ? 'PUBLIC' : qi(allRoles.get(oid)!));
    const roleId = roleRows.rows.find((r) => r.rolname === login)!.oid;
    // Disconnect every inherited/elevatable role path from the SQL login, not just the default owner.
    const memberships = await c.query<{
      role: string;
      grantor: string;
      admin_option: boolean;
      inherit_option: boolean;
      set_option: boolean;
    }>(
      `SELECT r.rolname AS role,g.rolname AS grantor,m.admin_option,m.inherit_option,m.set_option FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.roleid JOIN pg_roles g ON g.oid=m.grantor WHERE m.member=$1`,
      [roleId],
    );
    for (const m of memberships.rows)
      await run(
        `REVOKE ${qi(m.role)} FROM ${qi(login)} GRANTED BY ${qi(m.grantor)}`,
        `GRANT ${qi(m.role)} TO ${qi(login)} WITH ADMIN ${m.admin_option}, INHERIT ${m.inherit_option}, SET ${m.set_option} GRANTED BY ${qi(m.grantor)}`,
      );
    const settings = await c.query<{ rolconfig: string[] | null }>(
      'SELECT rolconfig FROM pg_roles WHERE oid=$1',
      [roleId],
    );
    for (const setting of ['role', 'default_transaction_read_only']) {
      const prior = settings.rows[0]?.rolconfig
        ?.find((s) => s.startsWith(setting + '='))
        ?.slice(setting.length + 1);
      await run(
        `ALTER ROLE ${qi(login)} ${setting === 'role' ? 'RESET role' : 'SET default_transaction_read_only=off'}`,
        prior === undefined
          ? `ALTER ROLE ${qi(login)} RESET ${setting}`
          : `ALTER ROLE ${qi(login)} SET ${setting} TO ${ql(prior)}`,
      );
    }
    const defaults = await c.query<{ value: string | null }>(
      `SELECT (SELECT split_part(v,'=',2) FROM unnest(setconfig) v WHERE v LIKE 'default_transaction_read_only=%') AS value FROM pg_db_role_setting WHERE setdatabase=(SELECT oid FROM pg_database WHERE datname=$1) AND setrole=0`,
      [database],
    );
    const priorDefault = defaults.rows[0]?.value;
    await run(
      `ALTER DATABASE ${qi(database)} SET default_transaction_read_only=on`,
      priorDefault && priorDefault !== 'on'
        ? `ALTER DATABASE ${qi(database)} SET default_transaction_read_only=${ql(priorDefault)}`
        : `ALTER DATABASE ${qi(database)} RESET default_transaction_read_only`,
    );

    const objects: ObjectAcl[] = [];
    const relationRows = await c.query<{
      oid: number;
      schema: string;
      name: string;
      kind: string;
      acl: Grant[];
      cleanup: boolean;
    }>(
      `SELECT t.oid,n.nspname AS schema,t.relname AS name,t.relkind AS kind,coalesce((SELECT json_agg(a) FROM aclexplode(coalesce(t.relacl,acldefault(CASE WHEN t.relkind='S' THEN 'S'::"char" ELSE 'r'::"char" END,t.relowner))) a),'[]') AS acl,has_table_privilege($1,t.oid,'SELECT,DELETE,TRUNCATE') AS cleanup FROM pg_class t JOIN pg_namespace n ON n.oid=t.relnamespace WHERE t.relkind IN ('r','p','v','m','S','f')`,
      [ownerRoleName(login)],
    );
    for (const r of relationRows.rows)
      if (guarded(r.schema))
        objects.push({
          oid: r.oid,
          catalog: 'pg_class',
          target: `${r.kind === 'S' ? 'SEQUENCE' : 'TABLE'} ${qi(r.schema)}.${qi(r.name)}`,
          acl: r.acl,
          cleanup: r.cleanup && r.kind !== 'S',
        });
    const columnRows = await c.query<{
      oid: number;
      schema: string;
      name: string;
      column: string;
      acl: Grant[];
    }>(
      `SELECT t.oid,n.nspname AS schema,t.relname AS name,a.attname AS column,(SELECT json_agg(x) FROM aclexplode(a.attacl) x) AS acl FROM pg_attribute a JOIN pg_class t ON t.oid=a.attrelid JOIN pg_namespace n ON n.oid=t.relnamespace WHERE a.attnum>0 AND NOT a.attisdropped AND a.attacl IS NOT NULL`,
    );
    for (const r of columnRows.rows)
      if (guarded(r.schema))
        objects.push({
          oid: r.oid,
          catalog: 'pg_class',
          target: `TABLE ${qi(r.schema)}.${qi(r.name)}`,
          column: r.column,
          acl: r.acl,
        });
    const schemas = await c.query<{ oid: number; name: string; acl: Grant[]; usable: boolean }>(
      `SELECT oid,nspname AS name,coalesce((SELECT json_agg(a) FROM aclexplode(coalesce(nspacl,acldefault('n',nspowner))) a),'[]') AS acl,has_schema_privilege($1,oid,'USAGE') AS usable FROM pg_namespace`,
      [ownerRoleName(login)],
    );
    for (const r of schemas.rows)
      if (guarded(r.name)) {
        objects.push({
          oid: r.oid,
          catalog: 'pg_namespace',
          target: `SCHEMA ${qi(r.name)}`,
          acl: r.acl,
        });
        if (
          r.usable &&
          !r.acl.some((a) => Number(a.grantee) === roleId && a.privilege_type === 'USAGE')
        )
          await run(
            `GRANT USAGE ON SCHEMA ${qi(r.name)} TO ${qi(login)}`,
            `REVOKE USAGE ON SCHEMA ${qi(r.name)} FROM ${qi(login)}`,
            { oid: r.oid, catalog: 'pg_namespace' },
          );
      }
    const db = await c.query<{ oid: number; acl: Grant[] }>(
      `SELECT oid,coalesce((SELECT json_agg(a) FROM aclexplode(coalesce(datacl,acldefault('d',datdba))) a),'[]') AS acl FROM pg_database WHERE datname=$1`,
      [database],
    );
    if (
      !db.rows[0]!.acl.some((a) => Number(a.grantee) === roleId && a.privilege_type === 'CONNECT')
    )
      await run(
        `GRANT CONNECT ON DATABASE ${qi(database)} TO ${qi(login)}`,
        `REVOKE CONNECT ON DATABASE ${qi(database)} FROM ${qi(login)}`,
      );
    objects.push({
      oid: db.rows[0]!.oid,
      catalog: 'pg_database',
      target: `DATABASE ${qi(database)}`,
      acl: db.rows[0]!.acl,
    });
    // SECURITY DEFINER functions must not be a route back to owner privileges, including via operators/triggers.
    const functions = await c.query<{
      oid: number;
      schema: string;
      identity: string;
      name: string;
      definer: boolean;
      acl: Grant[];
    }>(
      `SELECT p.oid,n.nspname AS schema,p.oid::regprocedure::text AS identity,p.proname AS name,p.prosecdef AS definer,coalesce((SELECT json_agg(a) FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a),'[]') AS acl FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE p.prokind IN ('f','p','w')`,
    );
    const lobGrowth = new Set([
      'lo_create',
      'lo_creat',
      'lo_from_bytea',
      'lo_import',
      'lo_put',
      'lowrite',
      'lo_truncate',
      'lo_truncate64',
    ]);
    for (const f of functions.rows)
      if (
        (guarded(f.schema) && f.definer) ||
        (f.schema === 'pg_catalog' && lobGrowth.has(f.name))
      ) {
        if (f.definer)
          await run(
            `ALTER ROUTINE ${f.identity} SECURITY INVOKER`,
            `ALTER ROUTINE ${f.identity} SECURITY DEFINER`,
            { oid: f.oid, catalog: 'pg_proc' },
          );
        objects.push({
          oid: f.oid,
          catalog: 'pg_proc',
          target: `ROUTINE ${f.identity}`,
          acl: f.acl,
        });
      }
    for (const object of objects) {
      // PostgreSQL JSON encodes oid values as strings; pg parses ordinary oid columns as numbers.
      object.acl = object.acl.map((a) => ({
        ...a,
        grantee: Number(a.grantee),
        grantor: Number(a.grantor),
      }));
      const affected = object.acl.filter((a) => a.grantee === 0 || roles.has(a.grantee));
      const growth = object.column
        ? ['INSERT', 'UPDATE', 'REFERENCES']
        : object.target.startsWith('TABLE')
          ? ['INSERT', 'UPDATE', 'REFERENCES', 'TRIGGER']
          : object.target.startsWith('SEQUENCE')
            ? ['USAGE', 'UPDATE']
            : object.target.startsWith('DATABASE')
              ? ['CREATE', 'TEMPORARY']
              : object.target.startsWith('SCHEMA')
                ? ['CREATE']
                : ['EXECUTE'];
      for (const acl of affected.filter((a) => growth.includes(a.privilege_type))) {
        const privilege = acl.privilege_type + (object.column ? `(${qi(object.column)})` : '');
        await run(
          `SET LOCAL ROLE ${who(acl.grantor)}; REVOKE ${privilege} ON ${object.target} FROM ${who(acl.grantee)}; RESET ROLE`,
          `SET LOCAL ROLE ${who(acl.grantor)}; GRANT ${privilege} ON ${object.target} TO ${who(acl.grantee)}${acl.is_grantable ? ' WITH GRANT OPTION' : ''}; RESET ROLE`,
          object,
        );
      }
      if (object.cleanup)
        for (const privilege of ['SELECT', 'DELETE', 'TRUNCATE']) {
          const effective = await c.query<{ ok: boolean }>(
            'SELECT has_table_privilege($1::name,$2::oid,$3::text) AS ok',
            [ownerRoleName(login), object.oid, privilege],
          );
          const explicit = affected.some(
            (a) => Number(a.grantee) === roleId && a.privilege_type === privilege,
          );
          if (effective.rows[0]?.ok && !explicit)
            await run(
              `GRANT ${privilege} ON ${object.target} TO ${qi(login)}`,
              `REVOKE ${privilege} ON ${object.target} FROM ${qi(login)}`,
              object,
            );
        }
    }
    await c.query(`INSERT INTO ${NS}.state(id,undo) VALUES(true,$1::jsonb)`, [
      JSON.stringify(undo),
    ]);
    await c.query('COMMIT');
  } catch (error) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw error;
  }
}
