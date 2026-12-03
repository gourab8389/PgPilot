import { Inject, Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import Docker from 'dockerode';
import { AgentError } from '../common/agent-error';
import { AGENT_ENV, type AgentEnv } from '../config/env';
import { POSTGRES_IMAGES } from './images';

export const LABEL_MANAGED = 'spernix.managed';
export const LABEL_INSTANCE = 'spernix.instance';
export const LABEL_KIND = 'spernix.kind';
export const LABEL_SHARED_CLUSTER = 'spernix.shared-cluster';
export const LABEL_PG_VERSION = 'spernix.pg-version';

export const POSTGRES_PORT = '5432/tcp';

function statusCode(error: unknown): number | undefined {
  return typeof error === 'object' && error !== null && 'statusCode' in error
    ? Number((error as { statusCode: unknown }).statusCode)
    : undefined;
}

export function isNotFound(error: unknown): boolean {
  return statusCode(error) === 404;
}

/** Docker Engine API access (dockerode). The only place in PG Pilot that talks to Docker. */
@Injectable()
export class DockerService implements OnApplicationBootstrap {
  private readonly logger = new Logger(DockerService.name);
  readonly docker: Docker;

  constructor(@Inject(AGENT_ENV) private readonly env: AgentEnv) {
    this.docker = env.DOCKER_SOCKET ? new Docker({ socketPath: env.DOCKER_SOCKET }) : new Docker();
  }

  /** Pulls the allowlisted images in the background so the first provision is not slowed. */
  onApplicationBootstrap(): void {
    if (this.env.NODE_ENV === 'test') return;
    for (const image of Object.values(POSTGRES_IMAGES)) {
      this.ensureImage(image).catch((error: Error) =>
        this.logger.warn(`Could not pre-pull ${image}: ${error.message}`),
      );
    }
  }

  async ping(): Promise<boolean> {
    try {
      await this.docker.ping();
      return true;
    } catch {
      return false;
    }
  }

  /** Runs a Docker call, turning "daemon unreachable" into a clean 503. */
  async call<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (statusCode(error) === undefined && !(error instanceof AgentError)) {
        throw AgentError.unavailable('Docker is not reachable');
      }
      throw error;
    }
  }

  /** Containers (running or not) carrying all of the given labels. */
  listContainers(labels: Record<string, string>): Promise<Docker.ContainerInfo[]> {
    const label = Object.entries(labels).map(([key, value]) => `${key}=${value}`);
    return this.call(() => this.docker.listContainers({ all: true, filters: { label } }));
  }

  async findContainer(labels: Record<string, string>): Promise<Docker.ContainerInfo | undefined> {
    const [first] = await this.listContainers(labels);
    return first;
  }

  inspect(id: string): Promise<Docker.ContainerInspectInfo> {
    return this.call(() => this.docker.getContainer(id).inspect());
  }

  /** Host ports bound by any PG Pilot container, running or stopped. */
  async usedHostPorts(): Promise<Set<number>> {
    const used = new Set<number>();
    for (const info of await this.listContainers({ [LABEL_MANAGED]: 'true' })) {
      const inspected = await this.inspect(info.Id);
      const port = hostPortOf(inspected);
      if (port) used.add(port);
      // Any other published port (PostgREST, pooler) is taken too.
      for (const bindings of Object.values(inspected.HostConfig.PortBindings ?? {})) {
        for (const binding of (bindings as { HostPort?: string }[] | null) ?? []) {
          const other = Number(binding.HostPort);
          if (Number.isInteger(other) && other > 0) used.add(other);
        }
      }
    }
    return used;
  }

  async ensureImage(image: string): Promise<void> {
    try {
      await this.call(() => this.docker.getImage(image).inspect());
      return;
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }
    this.logger.log(`Pulling ${image}`);
    const stream = await this.call(() => this.docker.pull(image));
    await new Promise<void>((resolve, reject) =>
      this.docker.modem.followProgress(stream, (error: Error | null) =>
        error ? reject(error) : resolve(),
      ),
    );
  }

  async ensureNetwork(name: string): Promise<void> {
    try {
      await this.call(() => this.docker.getNetwork(name).inspect());
    } catch (error) {
      if (!isNotFound(error)) throw error;
      try {
        await this.call(() =>
          this.docker.createNetwork({
            Name: name,
            Driver: 'bridge',
            Labels: { [LABEL_MANAGED]: 'true' },
          }),
        );
      } catch (createError) {
        if (statusCode(createError) !== 409) throw createError;
      }
    }
  }

  /** Creates the volume unless it exists. Returns true when this call created it. */
  async ensureVolume(name: string, labels: Record<string, string>): Promise<boolean> {
    try {
      await this.call(() => this.docker.getVolume(name).inspect());
      return false;
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }
    await this.call(() => this.docker.createVolume({ Name: name, Labels: labels }));
    return true;
  }

  /** Removes a container (stopping it first). Missing is fine. */
  async removeContainer(id: string): Promise<void> {
    try {
      await this.call(() => this.docker.getContainer(id).remove({ force: true }));
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }
  }

  async removeVolume(name: string): Promise<void> {
    try {
      await this.call(() => this.docker.getVolume(name).remove());
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }
  }

  async listVolumes(labels: Record<string, string>): Promise<string[]> {
    const label = Object.entries(labels).map(([key, value]) => `${key}=${value}`);
    const result = await this.call(() => this.docker.listVolumes({ filters: { label } }));
    return (result.Volumes ?? []).map((volume) => volume.Name);
  }

  async start(id: string): Promise<void> {
    try {
      await this.call(() => this.docker.getContainer(id).start());
    } catch (error) {
      if (statusCode(error) !== 304) throw error; // 304: already running
    }
  }

  async stop(id: string): Promise<void> {
    try {
      await this.call(() => this.docker.getContainer(id).stop({ t: 30 }));
    } catch (error) {
      if (statusCode(error) !== 304) throw error; // 304: already stopped
    }
  }
}

export function hostPortOf(info: Docker.ContainerInspectInfo): number | undefined {
  const binding = info.HostConfig.PortBindings?.[POSTGRES_PORT] as
    { HostPort?: string }[] | undefined;
  const port = Number(binding?.[0]?.HostPort);
  return Number.isInteger(port) && port > 0 ? port : undefined;
}
