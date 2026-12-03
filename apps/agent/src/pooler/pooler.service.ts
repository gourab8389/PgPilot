import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Inject, Injectable } from '@nestjs/common';
import type { PoolerRoute, PoolerState } from '@pg-pilot/types';
import type Docker from 'dockerode';
import { AgentError } from '../common/agent-error';
import { KeyedMutex } from '../common/keyed-mutex';
import { AGENT_ENV, type AgentEnv } from '../config/env';
import { DockerService, isNotFound, LABEL_KIND, LABEL_MANAGED } from '../docker/docker.service';
import {
  type PoolMode,
  POOLER_CONFIG_DIR,
  POOLER_CONTAINER_PORT,
  renderIni,
  renderUserlist,
  routesHash,
} from './pooler-config';
import { createTar, readFirstTarFile } from './tar';

/**
 * Pinned PgBouncer image. edoburu/pgbouncer is a small, actively maintained Alpine build that
 * tracks upstream releases; 1.26.1 supports max_prepared_statements in transaction mode
 * (needed since 1.21) and SCRAM pass-through. It runs as uid/gid 70 (postgres).
 */
export const PGBOUNCER_IMAGE = 'edoburu/pgbouncer:v1.26.1-p0';
const PGBOUNCER_UID = 70;
const LABEL_POOL_MODE = 'spernix.pool-mode';
const HASH_FILE = 'spernix-routes.sha256';
const MB = 1024 * 1024;

export const POOLER_CONTAINERS: Record<PoolMode, string> = {
  transaction: 'spernix-pgbouncer-tx',
  session: 'spernix-pgbouncer-session',
};

/** Docker create options for a PgBouncer container: same hardening as Postgres, no capabilities. */
export function poolerContainerOptions(
  mode: PoolMode,
  hostPort: number,
  bindHost: string,
  network: string,
): Docker.ContainerCreateOptions {
  return {
    name: POOLER_CONTAINERS[mode],
    Image: PGBOUNCER_IMAGE,
    Labels: { [LABEL_MANAGED]: 'true', [LABEL_KIND]: 'pooler', [LABEL_POOL_MODE]: mode },
    // Run pgbouncer directly: the image entrypoint would generate its own config.
    Entrypoint: ['/usr/bin/pgbouncer'],
    Cmd: [`${POOLER_CONFIG_DIR}/pgbouncer.ini`],
    ExposedPorts: { [`${POOLER_CONTAINER_PORT}/tcp`]: {} },
    HostConfig: {
      PortBindings: {
        [`${POOLER_CONTAINER_PORT}/tcp`]: [{ HostIp: bindHost, HostPort: String(hostPort) }],
      },
      NetworkMode: network,
      NanoCpus: 1e9,
      Memory: 256 * MB,
      MemorySwap: 256 * MB,
      PidsLimit: 128,
      RestartPolicy: { Name: 'unless-stopped' },
      LogConfig: { Type: 'json-file', Config: { 'max-size': '10m', 'max-file': '3' } },
      SecurityOpt: ['no-new-privileges:true'],
      CapDrop: ['ALL'],
    },
  };
}

async function streamToBuffer(stream: NodeJS.ReadableStream): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk as Buffer));
  return Buffer.concat(chunks);
}

/**
 * Two PgBouncer containers per node (transaction and session mode). The desired routes come
 * from the API in full; the applied hash lives inside each container, so the agent keeps no
 * state and repeated PUTs with the same routes change nothing.
 */
@Injectable()
export class PoolerService {
  private readonly lock = new KeyedMutex();

  constructor(
    private readonly docker: DockerService,
    @Inject(AGENT_ENV) private readonly env: AgentEnv,
  ) {}

  private hostPort(mode: PoolMode): number {
    return mode === 'transaction' ? this.env.POOLER_TX_PORT : this.env.POOLER_SESSION_PORT;
  }

  private readTls(): { cert: Buffer; key: Buffer } {
    try {
      return {
        cert: readFileSync(this.env.POOLER_TLS_CERT_FILE),
        key: readFileSync(this.env.POOLER_TLS_KEY_FILE),
      };
    } catch {
      throw AgentError.unavailable('Pooler TLS certificate or key file is missing');
    }
  }

  /** Applies the full desired route list to both poolers. Returns the applied hash. */
  apply(routes: PoolerRoute[]): Promise<{ routesHash: string; changed: boolean }> {
    return this.lock.run('pooler', async () => {
      const tls = this.readTls();
      const certHash = createHash('sha256').update(tls.cert).update(tls.key).digest('hex');
      const hash = routesHash(routes);
      const applied = createHash('sha256').update(`${hash}:${certHash}`).digest('hex');
      let changed = false;

      await this.docker.ensureImage(PGBOUNCER_IMAGE);
      await this.docker.ensureNetwork(this.env.DATA_NETWORK);
      for (const mode of ['transaction', 'session'] as PoolMode[]) {
        const container = await this.ensureContainer(mode);
        const current = await this.readFile(container, HASH_FILE);
        if (current?.toString('utf8').trim() === `${applied} ${hash}`) {
          const info = await this.docker.inspect(container.id);
          if (!info.State.Running) await this.docker.start(container.id);
          continue;
        }
        changed = true;
        await this.writeFiles(container, [
          ['pgbouncer.ini', Buffer.from(renderIni(routes, mode))],
          ['userlist.txt', Buffer.from(renderUserlist(routes))],
          ['tls.crt', tls.cert],
          ['tls.key', tls.key],
          [HASH_FILE, Buffer.from(`${applied} ${hash}\n`)],
        ]);
        const info = await this.docker.inspect(container.id);
        if (info.State.Running) {
          // RELOAD: new routes and userlist; existing client connections stay up.
          await this.docker.call(() => container.kill({ signal: 'SIGHUP' }));
        } else {
          await this.docker.start(container.id);
        }
      }
      return { routesHash: hash, changed };
    });
  }

  async state(): Promise<PoolerState> {
    const containers: PoolerState['containers'] = [];
    let routesHashValue: string | null = null;
    let routeCount = 0;
    for (const mode of ['transaction', 'session'] as PoolMode[]) {
      const container = this.docker.docker.getContainer(POOLER_CONTAINERS[mode]);
      let status = 'missing';
      try {
        status = (await this.docker.inspect(container.id)).State.Status;
      } catch (error) {
        if (!isNotFound(error)) throw error;
        containers.push({ name: POOLER_CONTAINERS[mode], mode, status });
        continue;
      }
      containers.push({ name: POOLER_CONTAINERS[mode], mode, status });
      if (mode === 'transaction') {
        const stored = (await this.readFile(container, HASH_FILE))?.toString('utf8').trim();
        routesHashValue = stored?.split(' ')[1] ?? null;
        const userlist = await this.readFile(container, 'userlist.txt');
        routeCount = userlist ? userlist.toString('utf8').split('\n').filter(Boolean).length : 0;
      }
    }
    return { routesHash: routesHashValue, routeCount, containers };
  }

  /** Creates the container (with an empty config, so it can start) if it does not exist. */
  private async ensureContainer(mode: PoolMode): Promise<Docker.Container> {
    const container = this.docker.docker.getContainer(POOLER_CONTAINERS[mode]);
    try {
      await this.docker.inspect(container.id);
      return container;
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }
    const created = await this.docker.call(() =>
      this.docker.docker.createContainer(
        poolerContainerOptions(
          mode,
          this.hostPort(mode),
          this.env.POOLER_BIND_HOST,
          this.env.DATA_NETWORK,
        ),
      ),
    );
    return created;
  }

  private async writeFiles(container: Docker.Container, files: [string, Buffer][]) {
    const archive = createTar(
      files.map(([name, content]) => ({
        name,
        content,
        mode: 0o600,
        uid: PGBOUNCER_UID,
        gid: PGBOUNCER_UID,
      })),
    );
    await this.docker.call(() => container.putArchive(archive, { path: POOLER_CONFIG_DIR }));
  }

  private async readFile(container: Docker.Container, name: string): Promise<Buffer | undefined> {
    try {
      const stream = await this.docker.call(() =>
        container.getArchive({ path: `${POOLER_CONFIG_DIR}/${name}` }),
      );
      return readFirstTarFile(await streamToBuffer(stream));
    } catch (error) {
      if (isNotFound(error)) return undefined;
      throw error;
    }
  }
}
