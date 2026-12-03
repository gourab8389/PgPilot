import { Inject, Injectable } from '@nestjs/common';
import type { PostgresVersion } from '@pg-pilot/types';
import type Docker from 'dockerode';
import { AgentError } from '../common/agent-error';
import { KeyedMutex } from '../common/keyed-mutex';
import { AGENT_ENV, type AgentEnv } from '../config/env';
import { DockerService, POSTGRES_PORT } from '../docker/docker.service';
import { POSTGRES_DATA_DIR, POSTGRES_IMAGES } from '../docker/images';
import { isHostPortFree, pickPort } from '../docker/ports';
import { ADMIN_ROLE } from './tenant';
import { postgresServerArgs } from './tuning';

export interface ContainerPlan {
  name: string;
  volumeName: string;
  labels: Record<string, string>;
  postgresVersion: PostgresVersion;
  adminPassword: string;
  cpuLimit: number;
  memoryLimitMb: number;
  /** Connections tenants may open in total (the server adds a few reserved ones). */
  maxConnections: number;
}

/**
 * Capabilities the official image needs: its entrypoint runs as root to chown the data
 * directory, then drops to the postgres user with gosu. Everything else is dropped.
 */
export const POSTGRES_CAPABILITIES = ['CHOWN', 'DAC_OVERRIDE', 'FOWNER', 'SETGID', 'SETUID'];

const MB = 1024 * 1024;

/** Docker create options for a Postgres container. Pure, so the hardening is unit-tested. */
export function containerOptions(
  plan: ContainerPlan,
  hostPort: number,
  network: string,
): Docker.ContainerCreateOptions {
  const memory = plan.memoryLimitMb * MB;
  return {
    name: plan.name,
    Image: POSTGRES_IMAGES[plan.postgresVersion],
    Labels: plan.labels,
    Env: [
      `POSTGRES_USER=${ADMIN_ROLE}`,
      `POSTGRES_PASSWORD=${plan.adminPassword}`,
      'POSTGRES_DB=postgres',
    ],
    Cmd: ['postgres', ...postgresServerArgs(plan)],
    ExposedPorts: { [POSTGRES_PORT]: {} },
    StopTimeout: 30,
    HostConfig: {
      // Loopback only: nothing outside this host can reach the port directly.
      PortBindings: { [POSTGRES_PORT]: [{ HostIp: '127.0.0.1', HostPort: String(hostPort) }] },
      Mounts: [{ Type: 'volume', Source: plan.volumeName, Target: POSTGRES_DATA_DIR }],
      NetworkMode: network,
      NanoCpus: Math.round(plan.cpuLimit * 1e9),
      Memory: memory,
      MemorySwap: memory,
      ShmSize: 128 * MB,
      PidsLimit: 256,
      RestartPolicy: { Name: 'unless-stopped' },
      LogConfig: { Type: 'json-file', Config: { 'max-size': '10m', 'max-file': '3' } },
      SecurityOpt: ['no-new-privileges:true'],
      CapDrop: ['ALL'],
      CapAdd: POSTGRES_CAPABILITIES,
    },
  };
}

export interface CreatedContainer {
  containerId: string;
  port: number;
  /** True when the volume was new; rollback removes only what this call created. */
  createdVolume: boolean;
}

@Injectable()
export class PostgresContainers {
  private readonly portLock = new KeyedMutex();

  constructor(
    private readonly docker: DockerService,
    @Inject(AGENT_ENV) private readonly env: AgentEnv,
  ) {}

  /** Creates and starts a container. On failure nothing it created is left behind. */
  async create(plan: ContainerPlan): Promise<CreatedContainer> {
    await this.docker.ensureImage(POSTGRES_IMAGES[plan.postgresVersion]);
    await this.docker.ensureNetwork(this.env.DATA_NETWORK);
    const createdVolume = await this.docker.ensureVolume(plan.volumeName, plan.labels);

    let containerId: string | undefined;
    try {
      // One allocation at a time, so two creates never pick the same port.
      return await this.portLock.run('ports', async () => {
        const port = await this.allocatePort();
        const container = await this.docker.call(() =>
          this.docker.docker.createContainer(containerOptions(plan, port, this.env.DATA_NETWORK)),
        );
        containerId = container.id;
        await this.docker.start(container.id);
        return { containerId: container.id, port, createdVolume };
      });
    } catch (error) {
      if (containerId) await this.docker.removeContainer(containerId).catch(() => undefined);
      if (createdVolume) await this.docker.removeVolume(plan.volumeName).catch(() => undefined);
      throw error;
    }
  }

  private async allocatePort(): Promise<number> {
    const used = await this.docker.usedHostPorts();
    const range = { start: this.env.PORT_RANGE_START, end: this.env.PORT_RANGE_END };
    for (let attempt = 0; attempt < 20; attempt++) {
      const port = pickPort(range, used);
      if (port === undefined) break;
      if (await isHostPortFree(port)) return port;
      used.add(port);
    }
    throw AgentError.unavailable('No free port in the configured range');
  }
}
