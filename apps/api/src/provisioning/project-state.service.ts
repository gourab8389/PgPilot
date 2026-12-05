import { ConflictException, Injectable } from '@nestjs/common';
import {
  canTransition,
  PROJECT_STATUS_LABELS,
  statusesAllowing,
  type ProjectStatus,
} from '@pg-pilot/types';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';

type StatusData = Omit<Prisma.ProjectUpdateManyMutationInput, 'status'>;

/**
 * The only code that changes a project's status. Each transition is a conditional update
 * (WHERE status IN the statuses allowed to reach the target), so concurrent jobs and requests
 * cannot apply an illegal transition even when they race.
 */
@Injectable()
export class ProjectStateService {
  constructor(private readonly prisma: PrismaService) {}

  /** Applies the transition if the project's current status allows it. Returns whether it did. */
  async transition(projectId: string, to: ProjectStatus, data: StatusData = {}): Promise<boolean> {
    const { count } = await this.prisma.project.updateMany({
      where: { id: projectId, status: { in: statusesAllowing(to) } },
      data: { ...data, status: to },
    });
    return count === 1;
  }

  /** For user requests: 409 with a readable reason when the transition is not allowed. */
  async transitionOrThrow(
    project: { id: string; status: ProjectStatus },
    to: ProjectStatus,
    action: string,
    data: StatusData = {},
  ): Promise<void> {
    assertTransition(project.status, to, action);
    if (!(await this.transition(project.id, to, data))) {
      throw new ConflictException('This project changed in the meantime; reload and try again');
    }
  }
}

export function assertTransition(from: ProjectStatus, to: ProjectStatus, action: string): void {
  if (!canTransition(from, to)) {
    throw new ConflictException(
      `Cannot ${action} a project that is ${PROJECT_STATUS_LABELS[from].toLowerCase()}`,
    );
  }
}
