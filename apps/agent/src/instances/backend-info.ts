import type { PostgresVersion } from '@pg-pilot/types';

/** Everything the agent needs to reach an instance's database, from the host or the data network. */
export interface BackendInfo {
  /** Container name on DATA_NETWORK (helper containers connect to it on port 5432). */
  containerName: string;
  version: PostgresVersion;
  /** Superuser of the container or cluster. Never leaves the agent. */
  adminPassword: string;
  /** Published port on 127.0.0.1, for the agent's own connections. */
  port: number;
  databaseName: string;
  roleName: string;
}
