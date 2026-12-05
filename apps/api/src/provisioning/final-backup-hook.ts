/**
 * Lets deleting a project take a last backup first without the provisioning module depending
 * on the backups module: BackupJobs registers itself here when the application starts.
 */
export type FinalBackupHook = (backupId: string) => Promise<void>;

let hook: FinalBackupHook | null = null;

export function setFinalBackupHook(next: FinalBackupHook | null): void {
  hook = next;
}

export async function runFinalBackup(backupId: string): Promise<void> {
  if (hook) await hook(backupId);
}
