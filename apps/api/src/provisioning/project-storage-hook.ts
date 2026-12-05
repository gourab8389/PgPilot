/**
 * Lets deleting a project remove its buckets, objects and keys without the provisioning module
 * depending on the storage module: BucketsService registers itself here at startup.
 */
export interface StorageProjectRef {
  id: string;
  instance?: { node: { agentUrl: string } } | null;
}
export type ProjectStorageCleanup = (projectId: string) => Promise<void>;

let cleanup: ProjectStorageCleanup | null = null;

export function setProjectStorageCleanup(next: ProjectStorageCleanup | null): void {
  cleanup = next;
}

/** Throws when the agent cannot confirm the removal, so the deletion job retries. */
export async function runProjectStorageCleanup(projectId: string): Promise<void> {
  if (cleanup) await cleanup(projectId);
}
