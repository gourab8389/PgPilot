import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type { Readable, Writable } from 'node:stream';
import type Docker from 'dockerode';
import { AGENT_ENV, type AgentEnv } from '../config/env';
import { DockerService, isNotFound } from '../docker/docker.service';
import { POSTGRES_IMAGES } from '../docker/images';
import type { PostgresVersion } from '@pg-pilot/types';
import { demuxDockerStream } from './demux';

export const LABEL_HELPER = 'spernix.helper';
export const LABEL_HELPER_OPERATION = 'spernix.helper.operation';
export const LABEL_HELPER_CREATED = 'spernix.helper.created';

const MB = 1024 * 1024;
/** A helper older than this is considered abandoned and removed by the sweeper. */
const ORPHAN_AFTER_MS = 6 * 60 * 60_000;

export interface HelperRun {
  version: PostgresVersion;
  /** The program (pg_dump, pg_restore, psql). Arguments are an array: there is no shell. */
  program: string;
  args: string[];
  /** Credentials go here, never into args. */
  env: Record<string, string>;
  operationId: string;
  stdin?: Readable;
  stdout?: Writable;
  signal?: AbortSignal;
}

export interface HelperResult {
  exitCode: number;
  /** Last part of stderr, for error messages. It holds no row data. */
  stderr: string;
}

/**
 * Hardened short-lived containers for pg_dump, pg_restore and psql. Same image as the
 * project's Postgres, only on the data network, read-only filesystem, all capabilities
 * dropped, resource limits, always removed afterwards (and swept if the agent dies).
 */
@Injectable()
export class HelperService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(HelperService.name);
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly docker: DockerService,
    @Inject(AGENT_ENV) private readonly env: AgentEnv,
  ) {}

  async onModuleInit(): Promise<void> {
    if (this.env.NODE_ENV === 'test') return;
    // Helpers left by a previous agent process belong to jobs that no longer run.
    await this.sweep(0).catch((error: Error) =>
      this.logger.warn(`Helper sweep failed: ${error.message}`),
    );
    this.timer = setInterval(() => {
      this.sweep(ORPHAN_AFTER_MS).catch(() => undefined);
    }, 10 * 60_000);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.timer);
  }

  /** Removes helper containers older than `olderThanMs`. Returns how many. */
  async sweep(olderThanMs: number): Promise<number> {
    const found = await this.docker.listContainers({ [LABEL_HELPER]: 'true' });
    let removed = 0;
    for (const info of found) {
      const created = Number(info.Labels[LABEL_HELPER_CREATED] ?? 0);
      if (Date.now() - created >= olderThanMs) {
        await this.docker.removeContainer(info.Id);
        removed++;
      }
    }
    return removed;
  }

  async list(): Promise<string[]> {
    return (await this.docker.listContainers({ [LABEL_HELPER]: 'true' })).map((c) => c.Id);
  }

  async run(spec: HelperRun): Promise<HelperResult> {
    const image = POSTGRES_IMAGES[spec.version];
    await this.docker.ensureImage(image);
    await this.docker.ensureNetwork(this.env.DATA_NETWORK);
    const memory = this.env.HELPER_MEMORY_MB * MB;
    const hasStdin = spec.stdin !== undefined;

    const container = await this.docker.call(() =>
      this.docker.docker.createContainer({
        Image: image,
        // The official entrypoint chowns data directories; helpers need none of that.
        Entrypoint: [spec.program],
        Cmd: spec.args,
        User: 'postgres',
        Env: Object.entries(spec.env).map(([key, value]) => `${key}=${value}`),
        Labels: {
          [LABEL_HELPER]: 'true',
          [LABEL_HELPER_OPERATION]: spec.operationId,
          [LABEL_HELPER_CREATED]: String(Date.now()),
        },
        AttachStdin: hasStdin,
        OpenStdin: hasStdin,
        StdinOnce: hasStdin,
        AttachStdout: true,
        AttachStderr: true,
        Tty: false,
        NetworkDisabled: false,
        HostConfig: {
          NetworkMode: this.env.DATA_NETWORK,
          ReadonlyRootfs: true,
          Tmpfs: { '/tmp': 'rw,noexec,nosuid,size=64m' },
          CapDrop: ['ALL'],
          SecurityOpt: ['no-new-privileges'],
          Privileged: false,
          PidsLimit: 128,
          Memory: memory,
          MemorySwap: memory,
          NanoCpus: 1e9,
          AutoRemove: false,
        },
      }),
    );

    // Stop the tool; the finally block below removes the container once it has exited.
    const abort = () => void container.kill().catch(() => undefined);
    spec.signal?.addEventListener('abort', abort, { once: true });
    try {
      const attached = hasStdin
        ? await this.attachWithStdin(container.id)
        : ((await container.attach({
            stream: true,
            stdout: true,
            stderr: true,
          })) as unknown as Readable & Writable);

      let stderr = '';
      demuxDockerStream(attached, spec.stdout ?? null, (chunk) => {
        stderr = (stderr + chunk.toString('utf8')).slice(-4000);
      });
      const ended = new Promise<void>((resolve) => {
        attached.once('end', resolve);
        attached.once('close', resolve);
        attached.once('error', resolve);
      });

      // A failing input (for example a damaged backup) must not leave the tool waiting for more.
      const failInput = () => {
        attached.destroy();
        abort();
      };
      spec.stdin?.on('error', failInput);
      // Connected before the start: Docker holds the input until the program is running.
      if (spec.stdin) {
        if (spec.stdin.destroyed || spec.stdin.errored) failInput();
        else spec.stdin.pipe(attached);
      }
      await container.start();
      const { StatusCode } = (await container.wait()) as { StatusCode: number };
      await Promise.race([ended, new Promise((resolve) => setTimeout(resolve, 5000))]);
      // The attach stream can end before its last frames are read; the container log has them.
      if (StatusCode !== 0 && stderr.trim() === '') {
        stderr = await this.tailStderr(container).catch(() => '');
      }
      return { exitCode: StatusCode, stderr: stderr.trim() };
    } finally {
      spec.signal?.removeEventListener('abort', abort);
      await this.removeQuietly(container);
    }
  }

  /**
   * Attaches with input. dockerode's own attach sends its options as the body of the upgrade
   * request, and Docker may hand those bytes to the program as stdin (a restore then sees
   * `{"stream":true,...}` in front of the dump). This request has no body at all.
   */
  private attachWithStdin(containerId: string): Promise<Readable & Writable> {
    return new Promise((resolve, reject) => {
      this.docker.docker.modem.dial(
        {
          path: `/containers/${containerId}/attach?stream=1&stdin=1&stdout=1&stderr=1`,
          method: 'POST',
          hijack: true,
          openStdin: true,
          isStream: true,
          // A zero-length body (Content-Length: 0): no bytes follow the upgrade headers.
          file: Buffer.alloc(0),
          statusCodes: { 200: true, 404: 'no such container', 500: 'server error' },
        },
        (error: Error | null, stream: unknown) =>
          error ? reject(error) : resolve(stream as Readable & Writable),
      );
    });
  }

  /** The last lines the helper wrote to stderr, read from Docker's log of the container. */
  private async tailStderr(container: Docker.Container): Promise<string> {
    const logs = (await container.logs({
      stdout: false,
      stderr: true,
      tail: 40,
    })) as unknown as Buffer;
    // Multiplexed frames: 8 byte header, then the text.
    let text = '';
    for (let at = 0; at + 8 <= logs.length;) {
      const size = logs.readUInt32BE(at + 4);
      text += logs.subarray(at + 8, at + 8 + size).toString('utf8');
      at += 8 + size;
    }
    return text.slice(-4000);
  }

  private async removeQuietly(container: Docker.Container): Promise<void> {
    try {
      await container.remove({ force: true, v: true });
    } catch (error) {
      if (!isNotFound(error)) this.logger.warn(`Could not remove helper ${container.id}`);
    }
  }
}
