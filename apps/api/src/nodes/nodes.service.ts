import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Env } from '../config/env.schema';
import { PrismaService } from '../prisma/prisma.service';

/** The node every deployment starts with: the agent next to this API. */
export const LOCAL_NODE_NAME = 'local-1';
/** Capacity of the local node when it is first created; operators may change it in the database. */
export const LOCAL_NODE_DEFAULT_MAX_PROJECTS = 50;

@Injectable()
export class NodesService implements OnApplicationBootstrap {
  private readonly logger = new Logger(NodesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  /** Upserts node "local-1" from AGENT_URL. Status and capacity are left alone on restart. */
  async onApplicationBootstrap(): Promise<void> {
    const agentUrl = this.config.get('AGENT_URL', { infer: true });
    await this.prisma.node.upsert({
      where: { name: LOCAL_NODE_NAME },
      create: { name: LOCAL_NODE_NAME, agentUrl, maxProjects: LOCAL_NODE_DEFAULT_MAX_PROJECTS },
      update: { agentUrl },
    });
    this.logger.log(`Node ${LOCAL_NODE_NAME} registered`);
  }
}
