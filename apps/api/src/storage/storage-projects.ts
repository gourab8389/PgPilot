import { projectQuota } from '@pg-pilot/types';
import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { STORAGE_LIMITS } from '@pg-pilot/types';
import { Prisma, ProjectStatus } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { findProject } from '../projects/project-lookup';

const withNode = { instance: { include: { node: true } } } as const;
export type StorageProject = Prisma.ProjectGetPayload<{ include: typeof withNode }>;

export interface ProjectStorageContext {
  project: StorageProject;
  /** The agent of the node the project lives on (it also runs that node's storage engine). */
  agentUrl: string;
  plan: (typeof STORAGE_LIMITS)[keyof typeof STORAGE_LIMITS];
}

/** Resolves a project of an organization for storage work: ACTIVE and placed on a node. */
@Injectable()
export class StorageProjects {
  constructor(private readonly prisma: PrismaService) {}

  async find(orgId: string, projectRef: string): Promise<StorageProject> {
    const project = await this.prisma.project.findFirst({
      where: findProject(orgId, projectRef),
      include: withNode,
    });
    if (!project) throw new NotFoundException('Project not found');
    return project;
  }

  context(project: StorageProject): ProjectStorageContext {
    if (project.status !== ProjectStatus.ACTIVE || !project.instance) {
      throw new ConflictException('Storage needs an active project');
    }
    return {
      project,
      agentUrl: project.instance.node.agentUrl,
      plan: {
        ...STORAGE_LIMITS[project.tier],
        totalBytes: projectQuota(project.tier, project.extraQuotaGb).fileLimitBytes,
      },
    };
  }

  /** For reads (listing buckets, usage): any project that is not deleted. */
  async active(orgId: string, projectRef: string): Promise<ProjectStorageContext> {
    return this.context(await this.find(orgId, projectRef));
  }
}
