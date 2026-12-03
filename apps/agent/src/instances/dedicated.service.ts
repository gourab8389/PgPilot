import { createHmac } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { AgentInstance, AgentInstanceSpec, PostgresVersion } from '@pg-pilot/types';
import { AgentError } from '../common/agent-error';
import { AGENT_ENV, type AgentEnv } from '../config/env';
import {
  DockerService,
  hostPortOf,
  LABEL_INSTANCE,
  LABEL_KIND,
  LABEL_MANAGED,
  LABEL_PG_VERSION,
} from '../docker/docker.service';
import type { BackendInfo } from './backend-info';
import { PostgresContainers } from './postgres-containers';
import {
  ensureTenant,
  moveObjectsToOwner,
  findTenant,
  rotateTenantPassword,
  hardenCluster,
  selectOne,
  waitUntilReady,
  withClient,
} from './tenant';

const KIND = 'DEDICATED_CONTAINER';
export const AGENT_HOST = '127.0.0.1';

export const dedicatedContainerName = (id: string) => `spernix-pg-${id}`;
export const dedicatedVolumeName = (id: string) => `spernix-pg-${id}-data`;

/** One container and one volume per project, found by the spernix.instance label. */
@Injectable()
export class DedicatedInstances {
  constructor(
    private readonly docker: DockerService,
    private readonly containers: PostgresContainers,
    @Inject(AGENT_ENV) private readonly env: AgentEnv,
  ) {}

  /**
   * The container's admin password, derived from SHARED_PG_SUPERUSER_PASSWORD and the
   * instance id, so the agent can recompute it after a restart without storing anything.
   */
  adminPassword(id: string): string {
    return createHmac('sha256', this.env.SHARED_PG_SUPERUSER_PASSWORD)
      .update(`dedicated-admin:${id}`)
      .digest('base64url');
  }

  private find(id: string) {
    return this.docker.findContainer({ [LABEL_MANAGED]: 'true', [LABEL_INSTANCE]: id });
  }

  async exists(id: string): Promise<boolean> {
    return (await this.find(id)) !== undefined;
  }

  async ensure(id: string, spec: AgentInstanceSpec): Promise<AgentInstance> {
    const existing = await this.find(id);
    const password = this.adminPassword(id);

    if (existing) {
      const info = await this.docker.inspect(existing.Id);
      const port = hostPortOf(info);
      if (!port) throw AgentError.conflict('Existing container has no published port');
      if (!info.State.Running) await this.docker.start(existing.Id);
      await waitUntilReady({ port, password });
      await withClient({ port, password }, (client) => ensureTenant(client, id, spec));
      await moveObjectsToOwner({ port, password, database: spec.databaseName }, spec.roleName);
      return this.describe(id, port, 'RUNNING');
    }

    const created = await this.containers.create({
      name: dedicatedContainerName(id),
      volumeName: dedicatedVolumeName(id),
      labels: {
        [LABEL_MANAGED]: 'true',
        [LABEL_INSTANCE]: id,
        [LABEL_KIND]: KIND,
        [LABEL_PG_VERSION]: spec.postgresVersion,
      },
      postgresVersion: spec.postgresVersion as PostgresVersion,
      adminPassword: password,
      cpuLimit: spec.cpuLimit,
      memoryLimitMb: spec.memoryLimitMb,
      maxConnections: spec.maxConnections,
    });
    try {
      await waitUntilReady({ port: created.port, password });
      await withClient({ port: created.port, password }, async (client) => {
        await hardenCluster(client);
        await ensureTenant(client, id, spec);
      });
      await moveObjectsToOwner(
        { port: created.port, password, database: spec.databaseName },
        spec.roleName,
      );
    } catch (error) {
      await this.docker.removeContainer(created.containerId).catch(() => undefined);
      if (created.createdVolume) {
        await this.docker.removeVolume(dedicatedVolumeName(id)).catch(() => undefined);
      }
      throw error;
    }
    return this.describe(id, created.port, 'RUNNING');
  }

  /** Undefined when no container carries this instance id. */
  async status(id: string): Promise<AgentInstance | undefined> {
    const existing = await this.find(id);
    if (!existing) return undefined;
    const info = await this.docker.inspect(existing.Id);
    const port = hostPortOf(info);
    if (!info.State.Running) {
      return this.describe(id, port, info.State.Restarting ? 'UNHEALTHY' : 'STOPPED');
    }
    if (port && (await selectOne({ port, password: this.adminPassword(id) }))) {
      return this.describe(id, port, 'RUNNING');
    }
    return { ...this.describe(id, port, 'UNHEALTHY'), detail: 'Postgres is not answering' };
  }

  /** Port and admin connection of a running instance, or undefined when it is not one of ours. */
  async target(
    id: string,
  ): Promise<{ port: number; admin: { port: number; password: string } } | undefined> {
    const existing = await this.find(id);
    if (!existing) return undefined;
    const info = await this.docker.inspect(existing.Id);
    const port = hostPortOf(info);
    if (!info.State.Running || !port) throw AgentError.unavailable('The database is not running');
    return { port, admin: { port, password: this.adminPassword(id) } };
  }

  async backend(id: string): Promise<BackendInfo | undefined> {
    const existing = await this.find(id);
    if (!existing) return undefined;
    const port = hostPortOf(await this.docker.inspect(existing.Id));
    if (!port) throw AgentError.unavailable('The database is not reachable');
    const adminPassword = this.adminPassword(id);
    const tenant = await withClient({ port, password: adminPassword }, (client) =>
      findTenant(client, id),
    );
    if (!tenant?.databaseName || !tenant.roleName) throw AgentError.notFound('Database not found');
    return {
      containerName: existing.Names[0]?.slice(1) ?? dedicatedContainerName(id),
      version: existing.Labels[LABEL_PG_VERSION] as PostgresVersion,
      adminPassword,
      port,
      databaseName: tenant.databaseName,
      roleName: tenant.roleName,
    };
  }

  async stop(id: string): Promise<AgentInstance> {
    const existing = await this.find(id);
    if (!existing) throw AgentError.notFound();
    await this.docker.stop(existing.Id);
    return (await this.status(id))!;
  }

  async rotatePassword(id: string, password: string): Promise<void> {
    const existing = await this.find(id);
    if (!existing) throw AgentError.notFound();
    const port = hostPortOf(await this.docker.inspect(existing.Id));
    if (!port) throw AgentError.unavailable('Instance is not reachable');
    await withClient({ port, password: this.adminPassword(id) }, async (client) => {
      const tenant = await findTenant(client, id);
      if (!tenant) throw AgentError.notFound();
      await rotateTenantPassword(client, tenant, password);
    });
  }

  async start(id: string): Promise<AgentInstance> {
    const existing = await this.find(id);
    if (!existing) throw AgentError.notFound();
    await this.docker.start(existing.Id);
    const port = hostPortOf(await this.docker.inspect(existing.Id));
    if (port) await waitUntilReady({ port, password: this.adminPassword(id) }, 60_000);
    return (await this.status(id))!;
  }

  /** Removes the container and every volume labelled with this instance. Missing is fine. */
  async remove(id: string): Promise<void> {
    for (const container of await this.docker.listContainers({ [LABEL_INSTANCE]: id })) {
      await this.docker.removeContainer(container.Id);
    }
    const volumes = new Set([
      dedicatedVolumeName(id),
      ...(await this.docker.listVolumes({ [LABEL_INSTANCE]: id })),
    ]);
    for (const volume of volumes) await this.docker.removeVolume(volume);
  }

  private describe(id: string, port: number | undefined, status: AgentInstance['status']) {
    return {
      status,
      kind: KIND,
      host: AGENT_HOST,
      port,
      containerName: dedicatedContainerName(id),
      volumeName: dedicatedVolumeName(id),
    } satisfies AgentInstance;
  }
}
