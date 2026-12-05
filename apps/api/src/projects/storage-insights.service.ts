import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import {
  projectQuota,
  type StorageInventory,
  type StorageInsights,
  type OrgStorageInsights,
} from '@pg-pilot/types';
import { PrismaService } from '../prisma/prisma.service';
import { AgentClient } from '../agent/agent-client';
import { QuotaService } from './quota.service';
import { findProject } from './project-lookup';

export function storageGrowth(
  samples: { at: string; bytes: number }[],
  limit: number,
  current: number,
) {
  const end = Date.parse(samples.at(-1)?.at ?? ''),
    recent = samples.filter((s) => Date.parse(s.at) >= end - 7 * 86400000);
  if (recent.length < 2 || end - Date.parse(recent[0]!.at) < 86400000)
    return { bytesPerDay: null, daysUntilLimit: null };
  const points = recent.map((s) => ({ x: (Date.parse(s.at) - end) / 86400000, y: s.bytes }));
  const mx = points.reduce((n, p) => n + p.x, 0) / points.length,
    my = points.reduce((n, p) => n + p.y, 0) / points.length;
  const denominator = points.reduce((n, p) => n + (p.x - mx) ** 2, 0),
    slope = points.reduce((n, p) => n + (p.x - mx) * (p.y - my), 0) / denominator;
  return {
    bytesPerDay: Math.round(slope),
    daysUntilLimit: current >= limit ? 0 : slope > 0 ? Math.ceil((limit - current) / slope) : null,
  };
}
@Injectable()
export class StorageInsightsService {
  constructor(
    private readonly db: PrismaService,
    private readonly quota: QuotaService,
    private readonly agent: AgentClient,
  ) {}
  async project(org: string, ref: string): Promise<StorageInsights> {
    const p = await this.db.project.findFirst({
      where: findProject(org, ref),
      include: { instance: { include: { node: true } } },
    });
    if (!p) throw new NotFoundException('Project not found');
    if (p.status !== 'ACTIVE' || !p.instance)
      throw new ConflictException('Storage insights require an active project');
    const usage = await this.quota.measure(p.id);
    const inventory = await this.agent.call<StorageInventory>(
      p.instance.node.agentUrl,
      'POST',
      `/v1/instances/${p.instance.id}/quota/insights`,
      {},
      30000,
    );
    const history = await this.db.projectUsageSample.findMany({
      where: { projectId: p.id, hourAt: { gte: new Date(Date.now() - 90 * 86400000) } },
      orderBy: { sampledAt: 'asc' },
      take: 2161,
    });
    const samples = history.map((s) => ({ at: s.sampledAt.toISOString(), bytes: Number(s.bytes) })),
      databaseBytes = Number(usage.databaseBytes),
      limitBytes = projectQuota(usage.tier, usage.extraQuotaGb).databaseLimitBytes;
    return {
      ...inventory,
      databaseBytes,
      limitBytes,
      guarded: usage.quotaReadOnly,
      samples,
      ...storageGrowth(samples, limitBytes, databaseBytes),
      growthMethod:
        'Least-squares trend over the last 7 days of hourly allocated-byte samples; at least 24 hours required. Excludes file storage. Forecast assumes unchanged workload and quota.',
    };
  }
  async org(org: string): Promise<OrgStorageInsights> {
    const rows = await this.db.project.findMany({
      where: { organizationId: org, deletedAt: null },
      orderBy: { databaseBytes: 'desc' },
      select: {
        id: true,
        slug: true,
        name: true,
        status: true,
        tier: true,
        extraQuotaGb: true,
        databaseBytes: true,
        quotaReadOnly: true,
        quotaMeasuredAt: true,
      },
    });
    const projects = rows.map((p) => {
      const bytes = Number(p.databaseBytes),
        limitBytes = projectQuota(p.tier, p.extraQuotaGb).databaseLimitBytes;
      return {
        id: p.id,
        slug: p.slug,
        name: p.name,
        status: p.status,
        bytes,
        limitBytes,
        percent: (bytes / limitBytes) * 100,
        guarded: p.quotaReadOnly,
        measuredAt: p.quotaMeasuredAt?.toISOString() ?? null,
      };
    });
    return {
      projects,
      totalBytes: projects.reduce((n, p) => n + p.bytes, 0),
      totalLimitBytes: projects.reduce((n, p) => n + p.limitBytes, 0),
      measuredAt: new Date().toISOString(),
    };
  }
}
