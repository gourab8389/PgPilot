import { Inject, Injectable } from '@nestjs/common';
import type { AgentInstance, AgentInstanceSpec, PostgresVersion } from '@pg-pilot/types';
import { AgentError } from '../common/agent-error';
import { KeyedMutex } from '../common/keyed-mutex';
import { AGENT_ENV, type AgentEnv } from '../config/env';
import {
  DockerService,
  hostPortOf,
  LABEL_KIND,
  LABEL_MANAGED,
  LABEL_PG_VERSION,
  LABEL_SHARED_CLUSTER,
} from '../docker/docker.service';
import { AGENT_HOST } from './dedicated.service';
import type { BackendInfo } from './backend-info';
import { PostgresContainers } from './postgres-containers';
import {
  Connection,
  dropTenant,
  ensureTenant,
  moveObjectsToOwner,
  findTenant,
  hardenCluster,
  rotateTenantPassword,
  selectOne,
  setTenantEnabled,
  Tenant,
  waitUntilReady,
  withClient,
} from './tenant';

const KIND = 'SHARED_DATABASE';
const CLUSTER_KIND = 'shared-cluster';

/** Size of each shared cluster; tenants are limited per role (CONNECTION LIMIT, timeouts). */
export const SHARED_CLUSTER_LIMITS = { cpuLimit: 2, memoryLimitMb: 2048, maxConnections: 300 };

export const sharedClusterName = (version: string) => `spernix-shared-pg${version}`;
export const sharedVolumeName = (version: string) => `spernix-shared-pg${version}-data`;

interface Located {
  tenant: Tenant;
  connection: Connection;
  clusterName: string;
}

/**
 * One cluster container per Postgres version, created on first use. Each project gets its own
 * role and database inside it; the COMMENT on both records which instance owns them.
 */
@Injectable()
export class SharedInstances {
  private readonly clusterLock = new KeyedMutex();

  constructor(
    private readonly docker: DockerService,
    private readonly containers: PostgresContainers,
    @Inject(AGENT_ENV) private readonly env: AgentEnv,
  ) {}

  private get password(): string {
    return this.env.SHARED_PG_SUPERUSER_PASSWORD;
  }

  /** Finds or creates the cluster for a version, starts it if needed, and waits until ready. */
  async ensureCluster(version: PostgresVersion): Promise<Connection> {
    return this.clusterLock.run(version, async () => {
      const existing = await this.docker.findContainer({
        [LABEL_MANAGED]: 'true',
        [LABEL_SHARED_CLUSTER]: version,
      });
      if (existing) {
        const info = await this.docker.inspect(existing.Id);
        const port = hostPortOf(info);
        if (!port) throw AgentError.conflict('Shared cluster has no published port');
        if (!info.State.Running) await this.docker.start(existing.Id);
        await waitUntilReady({ port, password: this.password });
        return { port, password: this.password };
      }

      const created = await this.containers.create({
        name: sharedClusterName(version),
        volumeName: sharedVolumeName(version),
        labels: {
          [LABEL_MANAGED]: 'true',
          [LABEL_KIND]: CLUSTER_KIND,
          [LABEL_SHARED_CLUSTER]: version,
          [LABEL_PG_VERSION]: version,
        },
        postgresVersion: version,
        adminPassword: this.password,
        ...SHARED_CLUSTER_LIMITS,
      });
      const connection = { port: created.port, password: this.password };
      try {
        await waitUntilReady(connection);
        await withClient(connection, hardenCluster);
      } catch (error) {
        await this.docker.removeContainer(created.containerId).catch(() => undefined);
        if (created.createdVolume) {
          await this.docker.removeVolume(sharedVolumeName(version)).catch(() => undefined);
        }
        throw error;
      }
      return connection;
    });
  }

  async ensure(id: string, spec: AgentInstanceSpec): Promise<AgentInstance> {
    const version = spec.postgresVersion as PostgresVersion;
    const connection = await this.ensureCluster(version);
    await withClient(connection, (client) => ensureTenant(client, id, spec));
    await moveObjectsToOwner({ ...connection, database: spec.databaseName }, spec.roleName);
    return {
      status: 'RUNNING',
      kind: KIND,
      host: AGENT_HOST,
      port: connection.port,
      containerName: sharedClusterName(version),
      volumeName: null,
    };
  }

  /**
   * Searches every shared cluster for the instance's marker. `unreachable` is true when some
   * cluster could not be asked, so "not found" is not certain.
   */
  private async locate(id: string): Promise<{ found?: Located; unreachable: boolean }> {
    let unreachable = false;
    const clusters = await this.docker.listContainers({
      [LABEL_MANAGED]: 'true',
      [LABEL_KIND]: CLUSTER_KIND,
    });
    for (const cluster of clusters) {
      const port = hostPortOf(await this.docker.inspect(cluster.Id));
      if (cluster.State !== 'running' || !port) {
        unreachable = true;
        continue;
      }
      const connection = { port, password: this.password };
      try {
        const tenant = await withClient(connection, (client) => findTenant(client, id));
        if (tenant) {
          const clusterName = cluster.Names[0]?.replace(/^\//, '') ?? '';
          return { found: { tenant, connection, clusterName }, unreachable };
        }
      } catch {
        unreachable = true;
      }
    }
    return { unreachable };
  }

  /** Undefined when no cluster holds this instance (or a cluster is down: see `unreachable`). */
  async status(id: string): Promise<AgentInstance | undefined> {
    const { found, unreachable } = await this.locate(id);
    if (!found) {
      return unreachable
        ? { status: 'UNHEALTHY', detail: 'A shared cluster is not reachable' }
        : undefined;
    }
    const { tenant, connection, clusterName } = found;
    const base = {
      kind: KIND,
      host: AGENT_HOST,
      port: connection.port,
      containerName: clusterName,
      volumeName: null,
    } as const;
    if (!tenant.databaseName || !tenant.roleName) {
      return { ...base, status: 'UNHEALTHY', detail: 'Database or role is missing' };
    }
    if (!tenant.allowConnections || !tenant.canLogin) return { ...base, status: 'STOPPED' };
    const healthy = await selectOne({ ...connection, database: tenant.databaseName });
    return healthy
      ? { ...base, status: 'RUNNING' }
      : { ...base, status: 'UNHEALTHY', detail: 'Database is not answering' };
  }

  /** Port and admin connection of the cluster that holds this instance. */
  async target(id: string): Promise<{ port: number; admin: Connection } | undefined> {
    const { found, unreachable } = await this.locate(id);
    if (!found) {
      if (unreachable) throw AgentError.unavailable('A shared cluster is not reachable');
      return undefined;
    }
    return { port: found.connection.port, admin: found.connection };
  }

  async backend(id: string): Promise<BackendInfo | undefined> {
    const { found, unreachable } = await this.locate(id);
    if (!found) {
      if (unreachable) throw AgentError.unavailable('A shared cluster is not reachable');
      return undefined;
    }
    const { tenant, connection, clusterName } = found;
    if (!tenant.databaseName || !tenant.roleName) throw AgentError.notFound('Database not found');
    return {
      containerName: clusterName,
      version: clusterName.replace('spernix-shared-pg', '') as PostgresVersion,
      adminPassword: connection.password,
      port: connection.port,
      databaseName: tenant.databaseName,
      roleName: tenant.roleName,
    };
  }

  async rotatePassword(id: string, password: string): Promise<void> {
    const { found, unreachable } = await this.locate(id);
    if (!found) {
      throw unreachable
        ? AgentError.unavailable('A shared cluster is not reachable')
        : AgentError.notFound();
    }
    await withClient(found.connection, (client) =>
      rotateTenantPassword(client, found.tenant, password),
    );
  }

  async setEnabled(id: string, enabled: boolean): Promise<AgentInstance> {
    const { found, unreachable } = await this.locate(id);
    if (!found) {
      throw unreachable
        ? AgentError.unavailable('A shared cluster is not reachable')
        : AgentError.notFound();
    }
    await withClient(found.connection, (client) => setTenantEnabled(client, found.tenant, enabled));
    return (await this.status(id))!;
  }

  /** Drops the database and role. Missing is fine, unless a cluster could not be checked. */
  async remove(id: string): Promise<void> {
    const { found, unreachable } = await this.locate(id);
    if (found) {
      await withClient(found.connection, (client) => dropTenant(client, found.tenant));
      return;
    }
    if (unreachable) throw AgentError.unavailable('A shared cluster is not reachable');
  }
}
