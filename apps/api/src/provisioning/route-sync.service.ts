import { Injectable, Logger } from '@nestjs/common';
import { poolerRoutesHash, scramSha256Verifier } from '@pg-pilot/types/agent-signing';
import type { PoolerRoute } from '@pg-pilot/types';
import { AgentClient } from '../agent/agent-client';
import { ProjectStatus } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { SecretBox } from '../secrets/secret-box';

/** The pooler listens for backends on the standard Postgres port inside the data network. */
const BACKEND_PORT = 5432;

/**
 * Builds the full desired pooler route list for a node (ACTIVE projects only) and pushes it
 * to the agent. The agent applies it idempotently, so calling this often is safe.
 */
@Injectable()
export class RouteSyncService {
  private readonly logger = new Logger(RouteSyncService.name);
  /** PBKDF2 is slow, so verifiers are cached by ciphertext (which changes on every rotation). */
  private readonly verifiers = new Map<string, string>();
  private chain: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly prisma: PrismaService,
    private readonly agent: AgentClient,
    private readonly secrets: SecretBox,
  ) {}

  /**
   * Pushes the node's routes. `include` adds projects that are not ACTIVE yet (the one being
   * provisioned) so its route exists before it is marked ACTIVE. Runs one at a time.
   */
  syncNode(nodeId: string, include: string[] = []): Promise<void> {
    const run = this.chain.then(() => this.push(nodeId, include));
    this.chain = run.catch(() => undefined);
    return run;
  }

  /** Hash of the routes this node should have, for comparison with the agent's. */
  async desiredHash(nodeId: string): Promise<string> {
    return poolerRoutesHash(await this.desiredRoutes(nodeId, []));
  }

  async desiredRoutes(nodeId: string, include: string[]): Promise<PoolerRoute[]> {
    const instances = await this.prisma.projectInstance.findMany({
      where: {
        nodeId,
        containerName: { not: null },
        project: {
          deletedAt: null,
          OR: [{ status: ProjectStatus.ACTIVE }, { id: { in: include } }],
        },
      },
      include: { project: { select: { id: true } } },
    });
    return instances.map((instance) => ({
      databaseName: instance.databaseName,
      roleName: instance.roleName,
      scramVerifier: this.verifier(instance),
      backendHost: instance.containerName!,
      backendPort: BACKEND_PORT,
      maxConnections: instance.maxConnections,
    }));
  }

  private verifier(instance: {
    projectId: string;
    roleName: string;
    passwordCiphertext: string;
    passwordKeyId: string;
  }): string {
    const cacheKey = `${instance.passwordKeyId}:${instance.passwordCiphertext}`;
    const cached = this.verifiers.get(cacheKey);
    if (cached) return cached;
    const password = this.secrets.open(
      { ciphertext: instance.passwordCiphertext, keyId: instance.passwordKeyId },
      instance.projectId,
    );
    const verifier = scramSha256Verifier(instance.roleName, password);
    // Rotated passwords leave stale entries behind; a bound keeps memory flat.
    if (this.verifiers.size >= 10_000) this.verifiers.clear();
    this.verifiers.set(cacheKey, verifier);
    return verifier;
  }

  private async push(nodeId: string, include: string[]): Promise<void> {
    const node = await this.prisma.node.findUniqueOrThrow({ where: { id: nodeId } });
    const routes = await this.desiredRoutes(nodeId, include);
    const result = await this.agent.applyPoolerRoutes(node.agentUrl, routes);
    if (result.changed) this.logger.log(`Pooler routes updated on ${node.name}: ${routes.length}`);
  }
}
