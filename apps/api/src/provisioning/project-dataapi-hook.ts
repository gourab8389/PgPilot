/**
 * Lets the provisioning, reconciler and query modules reach the Data API and Realtime without a
 * module dependency: DataApiService registers itself here when the application starts.
 */
export interface DataApiHooks {
  /** Project deletion: containers, roles and realtime triggers go. Throws so the job retries. */
  cleanup(projectId: string): Promise<void>;
  /** Every minute: keeps desired and actual state in line. */
  reconcile(): Promise<void>;
  /** After DDL in the query editor: reload the schema cache (best effort). */
  schemaChanged(projectId: string): Promise<void>;
}

let hooks: DataApiHooks | null = null;

export function setDataApiHooks(next: DataApiHooks | null): void {
  hooks = next;
}
export const runDataApiCleanup = (projectId: string) => hooks?.cleanup(projectId) ?? Promise.resolve();
export const runDataApiReconcile = () => hooks?.reconcile() ?? Promise.resolve();
export const runSchemaChanged = (projectId: string) => hooks?.schemaChanged(projectId) ?? Promise.resolve();
