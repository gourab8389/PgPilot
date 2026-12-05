import type { Prisma } from '../generated/prisma/client';
import { PROJECT_REF_PATTERN } from './project-ref';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Where clause for a non-deleted project of an organization, by id, public ref or slug. */
export function findProject(orgId: string, projectRef: string): Prisma.ProjectWhereInput {
  return {
    organizationId: orgId,
    deletedAt: null,
    ...(UUID_PATTERN.test(projectRef)
      ? { id: projectRef.toLowerCase() }
      : PROJECT_REF_PATTERN.test(projectRef)
        ? { ref: projectRef }
        : { slug: projectRef.toLowerCase() }),
  };
}
