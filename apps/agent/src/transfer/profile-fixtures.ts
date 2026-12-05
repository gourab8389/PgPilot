import { escapeIdentifier, type Client } from 'pg';
import { ownerRoleName } from '../instances/tenant';

/** Benchmark DDL must have the same ownership as SQL issued by a project login. */
export async function seedProfileTables(client: Client, login: string, sql: string): Promise<void> {
  await client.query('BEGIN');
  try {
    await client.query(`SET LOCAL ROLE ${escapeIdentifier(ownerRoleName(login))}`);
    await client.query(sql);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  }
}
