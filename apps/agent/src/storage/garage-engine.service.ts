import { Inject, Injectable, Logger } from '@nestjs/common';
import { AgentError } from '../common/agent-error';
import { KeyedMutex } from '../common/keyed-mutex';
import { AGENT_ENV, type AgentEnv } from '../config/env';
import { DockerService, isNotFound } from '../docker/docker.service';
import { STORAGE_ENGINE_IMAGE } from '../docker/images';
import { createTar } from '../pooler/tar';

export const LABEL_STORAGE_ENGINE = 'spernix.storage-engine';
const CONFIG_DIR = '/var/lib/garage';
const CONFIG_PATH = `${CONFIG_DIR}/garage.toml`;
/** Nominal capacity given to the single node in the layout; real limits are quotas. */
const NODE_CAPACITY_BYTES = 1_000_000_000_000;
export const ADMIN_KEY_NAME = 'spernix-agent';

interface AdminKey {
  accessKeyId: string;
  secretAccessKey: string;
}

/**
 * Runs and talks to the Garage container: starts it (own named volume, data network, ports on
 * 127.0.0.1 only), applies the single node layout, and offers the admin API. The admin token
 * and the agent's own S3 key never leave this process.
 */
@Injectable()
export class GarageEngine {
  private readonly logger = new Logger(GarageEngine.name);
  private readonly lock = new KeyedMutex();
  private ready: Promise<void> | null = null;
  private adminKey: AdminKey | null = null;

  constructor(
    private readonly docker: DockerService,
    @Inject(AGENT_ENV) readonly env: AgentEnv,
  ) {}

  get containerName(): string {
    return this.env.STORAGE_CONTAINER_NAME;
  }
  get volumeName(): string {
    return `${this.env.STORAGE_CONTAINER_NAME}-data`;
  }
  /** Where the agent itself reaches the S3 API. */
  get internalEndpoint(): string {
    return `http://127.0.0.1:${this.env.STORAGE_S3_PORT}`;
  }
  /** Base of presigned URLs handed to clients. */
  get publicEndpoint(): string {
    return this.env.STORAGE_PUBLIC_ENDPOINT ?? this.internalEndpoint;
  }
  get region(): string {
    return 'garage';
  }

  /** Starts the engine when needed and waits until it serves requests. Cheap once ready. */
  ensureRunning(): Promise<void> {
    if (!this.ready) {
      this.ready = this.lock
        .run('engine', () => this.start())
        .catch((error) => {
          this.ready = null;
          throw error;
        });
    }
    return this.ready;
  }

  /** Forgets cached state so the next call re-checks Docker (used after a stop or failure). */
  reset(): void {
    this.ready = null;
    this.adminKey = null;
  }

  async version(): Promise<string | null> {
    try {
      const status = await this.admin<{ nodes: { garageVersion: string }[] }>(
        'GET',
        '/v2/GetClusterStatus',
        undefined,
        false,
      );
      return status.nodes[0]?.garageVersion ?? null;
    } catch {
      return null;
    }
  }

  async isHealthy(): Promise<boolean> {
    try {
      const response = await fetch(`http://127.0.0.1:${this.env.STORAGE_ADMIN_PORT}/health`, {
        signal: AbortSignal.timeout(3000),
      });
      return response.status === 200;
    } catch {
      return false;
    }
  }

  /** JSON call to the admin API. `ensure` is false while the engine is being started. */
  async admin<T>(method: 'GET' | 'POST', path: string, body?: unknown, ensure = true): Promise<T> {
    if (ensure) await this.ensureRunning();
    let response: Response;
    try {
      response = await fetch(`http://127.0.0.1:${this.env.STORAGE_ADMIN_PORT}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${this.env.STORAGE_ADMIN_TOKEN}`,
          'content-type': 'application/json',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(30_000),
      });
    } catch {
      this.reset();
      throw AgentError.unavailable('The storage engine is not reachable');
    }
    const text = await response.text();
    if (!response.ok) {
      // Messages from the engine name buckets and keys but never secrets.
      const message = (() => {
        try {
          return (JSON.parse(text) as { message?: string }).message ?? text;
        } catch {
          return text;
        }
      })();
      if (response.status === 404) throw AgentError.notFound(message.slice(0, 200));
      if (response.status === 409) throw AgentError.conflict(message.slice(0, 200));
      throw AgentError.failed(`The storage engine refused the request: ${message.slice(0, 200)}`);
    }
    return (text ? JSON.parse(text) : {}) as T;
  }

  /** The agent's own S3 key: owner of every bucket it creates. Created on first use. */
  async adminCredentials(): Promise<AdminKey> {
    await this.ensureRunning();
    if (this.adminKey) return this.adminKey;
    const listed = await this.admin<{ id: string; name: string }[]>('GET', '/v2/ListKeys');
    const existing = listed.find((key) => key.name === ADMIN_KEY_NAME);
    const key = existing
      ? await this.admin<AdminKey>(
          'GET',
          `/v2/GetKeyInfo?id=${encodeURIComponent(existing.id)}&showSecretKey=true`,
        )
      : await this.admin<AdminKey>('POST', '/v2/CreateKey', { name: ADMIN_KEY_NAME });
    this.adminKey = { accessKeyId: key.accessKeyId, secretAccessKey: key.secretAccessKey };
    return this.adminKey;
  }

  // --- container ------------------------------------------------------------------------------

  private async start(): Promise<void> {
    const labels = { [LABEL_STORAGE_ENGINE]: this.containerName };
    let existing = await this.docker.findContainer(labels);
    if (!existing) {
      await this.docker.ensureImage(STORAGE_ENGINE_IMAGE);
      await this.docker.ensureNetwork(this.env.DATA_NETWORK);
      await this.docker.ensureVolume(this.volumeName, labels);
      const container = await this.docker.call(() =>
        this.docker.docker.createContainer({
          name: this.containerName,
          Image: STORAGE_ENGINE_IMAGE,
          Cmd: ['/garage', '-c', CONFIG_PATH, 'server'],
          Env: [
            `GARAGE_RPC_SECRET=${this.env.STORAGE_RPC_SECRET}`,
            `GARAGE_ADMIN_TOKEN=${this.env.STORAGE_ADMIN_TOKEN}`,
          ],
          Labels: labels,
          ExposedPorts: { '3900/tcp': {}, '3903/tcp': {} },
          HostConfig: {
            NetworkMode: this.env.DATA_NETWORK,
            // Loopback only; public access comes through the proxy.
            PortBindings: {
              '3900/tcp': [{ HostIp: '127.0.0.1', HostPort: String(this.env.STORAGE_S3_PORT) }],
              '3903/tcp': [{ HostIp: '127.0.0.1', HostPort: String(this.env.STORAGE_ADMIN_PORT) }],
            },
            Binds: [`${this.volumeName}:${CONFIG_DIR}`],
            ReadonlyRootfs: true,
            CapDrop: ['ALL'],
            SecurityOpt: ['no-new-privileges'],
            Privileged: false,
            PidsLimit: 512,
            Memory: this.env.STORAGE_MEMORY_MB * 1024 * 1024,
            MemorySwap: this.env.STORAGE_MEMORY_MB * 1024 * 1024,
            NanoCpus: 2e9,
            RestartPolicy: { Name: 'unless-stopped' },
          },
        }),
      );
      await this.docker.call(() =>
        container.putArchive(
          createTar([
            { name: 'garage.toml', content: Buffer.from(this.config()), mode: 0o644, uid: 0, gid: 0 },
          ]),
          { path: CONFIG_DIR },
        ),
      );
      await this.docker.start(container.id);
    } else {
      const info = await this.docker.inspect(existing.Id);
      if (!info.State.Running) await this.docker.start(existing.Id);
      existing = undefined;
    }
    await this.waitForAdmin();
    await this.applyLayout();
    await this.waitHealthy();
  }

  /** No secrets here: the RPC secret and admin token come from the environment. */
  private config(): string {
    return [
      `metadata_dir = "${CONFIG_DIR}/meta"`,
      `data_dir = "${CONFIG_DIR}/data"`,
      'db_engine = "sqlite"',
      'replication_factor = 1',
      'rpc_bind_addr = "[::]:3901"',
      'rpc_public_addr = "127.0.0.1:3901"',
      '',
      '[s3_api]',
      `s3_region = "${this.region}"`,
      'api_bind_addr = "[::]:3900"',
      '',
      '[admin]',
      'api_bind_addr = "[::]:3903"',
      '',
    ].join('\n');
  }

  private async waitForAdmin(): Promise<void> {
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      try {
        await this.admin('GET', '/v2/GetClusterStatus', undefined, false);
        return;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    }
    throw AgentError.unavailable('The storage engine did not start in time');
  }

  private async applyLayout(): Promise<void> {
    const status = await this.admin<{ layoutVersion: number; nodes: { id: string }[] }>(
      'GET',
      '/v2/GetClusterStatus',
      undefined,
      false,
    );
    if (status.layoutVersion > 0) return;
    const node = status.nodes[0];
    if (!node) throw AgentError.unavailable('The storage engine reports no node');
    await this.admin(
      'POST',
      '/v2/UpdateClusterLayout',
      { roles: [{ id: node.id, zone: 'dc1', capacity: NODE_CAPACITY_BYTES, tags: [] }] },
      false,
    );
    await this.admin('POST', '/v2/ApplyClusterLayout', { version: 1 }, false);
  }

  private async waitHealthy(): Promise<void> {
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      if (await this.isHealthy()) return;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    throw AgentError.unavailable('The storage engine is not healthy');
  }

  /** Test and teardown helper: removes the container, optionally its volume. */
  async destroy(removeVolume: boolean): Promise<void> {
    const found = await this.docker.findContainer({ [LABEL_STORAGE_ENGINE]: this.containerName });
    if (found) await this.docker.removeContainer(found.Id);
    if (removeVolume) await this.docker.removeVolume(this.volumeName);
    this.reset();
  }

  /** Stops the container without removing anything (used to prove data persists). */
  async restart(): Promise<void> {
    const found = await this.docker.findContainer({ [LABEL_STORAGE_ENGINE]: this.containerName });
    if (!found) return;
    this.reset();
    await this.docker.stop(found.Id);
    await this.docker.start(found.Id);
    await this.ensureRunning();
  }
}

export { isNotFound };
