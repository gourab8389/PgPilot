import { Inject, Injectable, Logger } from '@nestjs/common';
import type { AgentCapacity, AgentInstance, AgentInstanceSpec } from '@pg-pilot/types';
import { AgentError } from '../common/agent-error';
import { KeyedMutex } from '../common/keyed-mutex';
import { AGENT_ENV, type AgentEnv } from '../config/env';
import { DockerService, LABEL_MANAGED } from '../docker/docker.service';
import { freePorts } from '../docker/ports';
import type { BackendInfo } from './backend-info';
import { DedicatedInstances } from './dedicated.service';
import { SharedInstances } from './shared.service';

/**
 * Entry point for instance operations. Every operation for one instance id runs one at a
 * time, and each is idempotent, so the API can retry any of them safely.
 */
@Injectable()
export class InstancesService {
  private readonly logger = new Logger(InstancesService.name);
  private readonly locks = new KeyedMutex();

  constructor(
    private readonly docker: DockerService,
    private readonly dedicated: DedicatedInstances,
    private readonly shared: SharedInstances,
    @Inject(AGENT_ENV) private readonly env: AgentEnv,
  ) {}

  ensure(id: string, spec: AgentInstanceSpec): Promise<AgentInstance> {
    return this.locks.run(id, () =>
      this.guard('create', async () => {
        if (spec.kind === 'DEDICATED_CONTAINER') return this.dedicated.ensure(id, spec);
        if (await this.dedicated.exists(id)) {
          throw AgentError.conflict('Instance already exists as a dedicated container');
        }
        return this.shared.ensure(id, spec);
      }),
    );
  }

  status(id: string): Promise<AgentInstance> {
    return this.guard('status', async () => {
      return (
        (await this.dedicated.status(id)) ?? (await this.shared.status(id)) ?? { status: 'MISSING' }
      );
    });
  }

  stop(id: string): Promise<AgentInstance> {
    return this.locks.run(id, () =>
      this.guard('stop', async () =>
        (await this.dedicated.exists(id))
          ? this.dedicated.stop(id)
          : this.shared.setEnabled(id, false),
      ),
    );
  }

  start(id: string): Promise<AgentInstance> {
    return this.locks.run(id, () =>
      this.guard('start', async () =>
        (await this.dedicated.exists(id))
          ? this.dedicated.start(id)
          : this.shared.setEnabled(id, true),
      ),
    );
  }

  /** Where to reach the instance's database from the agent. Throws not found when unknown. */
  async queryTarget(
    id: string,
  ): Promise<{ port: number; admin: { port: number; password: string } }> {
    const found = (await this.dedicated.target(id)) ?? (await this.shared.target(id));
    if (!found) throw AgentError.notFound();
    return found;
  }

  /** Database coordinates of an instance, for backups, restores and exports. */
  async backendOf(id: string): Promise<BackendInfo> {
    const found = (await this.dedicated.backend(id)) ?? (await this.shared.backend(id));
    if (!found) throw AgentError.notFound();
    return found;
  }

  rotatePassword(id: string, password: string): Promise<void> {
    return this.locks.run(id, () =>
      this.guard('rotate-password', async () =>
        (await this.dedicated.exists(id))
          ? this.dedicated.rotatePassword(id, password)
          : this.shared.rotatePassword(id, password),
      ),
    );
  }

  remove(id: string): Promise<void> {
    return this.locks.run(id, () =>
      this.guard('delete', async () => {
        await this.dedicated.remove(id);
        await this.shared.remove(id);
      }),
    );
  }

  async capacity(): Promise<AgentCapacity> {
    if (!(await this.docker.ping())) {
      return { dockerReachable: false, containersRunning: 0, portsFree: 0 };
    }
    const managed = await this.docker.listContainers({ [LABEL_MANAGED]: 'true' });
    const used = await this.docker.usedHostPorts();
    const range = { start: this.env.PORT_RANGE_START, end: this.env.PORT_RANGE_END };
    return {
      dockerReachable: true,
      containersRunning: managed.filter((container) => container.State === 'running').length,
      portsFree: freePorts(range, used).length,
    };
  }

  /**
   * Lets AgentErrors through; anything else (Docker or Postgres errors) becomes a generic
   * error. Driver messages are logged, but they are never sent back, so they cannot leak.
   */
  private async guard<T>(operation: string, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof AgentError) throw error;
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`Instance ${operation} failed: ${message}`);
      throw AgentError.failed(`Instance ${operation} failed`);
    }
  }
}
