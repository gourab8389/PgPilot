import type { AuditAction } from '@pg-pilot/types';
import {
  IconBuilding,
  IconCode,
  IconDatabase,
  IconDatabaseExport,
  IconFileExport,
  IconBolt,
  IconBucket,
  IconKey,
  IconMailCheck,
  IconShieldCheck,
  IconUser,
  IconUsers,
  IconUsersPlus,
} from '@/components/icons';

export interface AuditActionDetails {
  label: string;
  icon: typeof IconUser;
  group:
    | 'Authentication'
    | 'Organization'
    | 'Members'
    | 'Invitations'
    | 'Projects'
    | 'Backups'
    | 'Storage'
    | 'API';
}

/** Readable label, icon and group for every audit action (exhaustive by type). */
export const AUDIT_ACTION_DETAILS: Record<AuditAction, AuditActionDetails> = {
  'auth.signup': { label: 'Signed up', icon: IconUser, group: 'Authentication' },
  'auth.login': { label: 'Logged in', icon: IconKey, group: 'Authentication' },
  'auth.login_failed': { label: 'Failed login', icon: IconShieldCheck, group: 'Authentication' },
  'auth.logout': { label: 'Logged out', icon: IconKey, group: 'Authentication' },
  'auth.email_verified': { label: 'Verified email', icon: IconMailCheck, group: 'Authentication' },
  'auth.password_reset': { label: 'Reset password', icon: IconKey, group: 'Authentication' },
  'org.created': { label: 'Created organization', icon: IconBuilding, group: 'Organization' },
  'org.updated': { label: 'Updated organization', icon: IconBuilding, group: 'Organization' },
  'org.deleted': { label: 'Deleted organization', icon: IconBuilding, group: 'Organization' },
  'org.ownership_transferred': {
    label: 'Transferred ownership',
    icon: IconShieldCheck,
    group: 'Organization',
  },
  'member.role_changed': { label: 'Changed member role', icon: IconUsers, group: 'Members' },
  'member.removed': { label: 'Removed member', icon: IconUsers, group: 'Members' },
  'member.left': { label: 'Left organization', icon: IconUsers, group: 'Members' },
  'invitation.created': { label: 'Invited member', icon: IconUsersPlus, group: 'Invitations' },
  'invitation.revoked': { label: 'Revoked invitation', icon: IconUsersPlus, group: 'Invitations' },
  'invitation.resent': { label: 'Resent invitation', icon: IconUsersPlus, group: 'Invitations' },
  'invitation.accepted': {
    label: 'Accepted invitation',
    icon: IconUsersPlus,
    group: 'Invitations',
  },
  'transfer.dry_run': {
    label: 'Previewed data transfer',
    icon: IconDatabaseExport,
    group: 'Projects',
  },
  'transfer.started': {
    label: 'Started data transfer',
    icon: IconDatabaseExport,
    group: 'Projects',
  },
  'transfer.completed': {
    label: 'Completed data transfer',
    icon: IconDatabaseExport,
    group: 'Projects',
  },
  'transfer.failed': { label: 'Data transfer failed', icon: IconDatabaseExport, group: 'Projects' },
  'transfer.cancelled': {
    label: 'Cancelled data transfer',
    icon: IconDatabaseExport,
    group: 'Projects',
  },
  'transfer.source_deleted': {
    label: 'Deleted verified source rows',
    icon: IconDatabaseExport,
    group: 'Projects',
  },
  'project.quota_updated': {
    label: 'Updated storage quota',
    icon: IconDatabase,
    group: 'Projects',
  },
  'project.quota_warning': {
    label: 'Storage quota warning',
    icon: IconDatabase,
    group: 'Projects',
  },
  'project.quota_readonly': {
    label: 'Storage limit reached',
    icon: IconDatabase,
    group: 'Projects',
  },
  'project.storage_cleanup': { label: 'Storage cleanup', icon: IconDatabase, group: 'Projects' },
  'project.quota_restored': {
    label: 'Storage writes restored',
    icon: IconDatabase,
    group: 'Projects',
  },
  'project.created': { label: 'Created project', icon: IconDatabase, group: 'Projects' },
  'project.updated': { label: 'Updated project', icon: IconDatabase, group: 'Projects' },
  'project.deleted': { label: 'Deleted project', icon: IconDatabase, group: 'Projects' },
  'project.provisioned': { label: 'Provisioned project', icon: IconDatabase, group: 'Projects' },
  'project.provision_failed': {
    label: 'Project provisioning failed',
    icon: IconDatabase,
    group: 'Projects',
  },
  'project.paused': { label: 'Paused project', icon: IconDatabase, group: 'Projects' },
  'project.resumed': { label: 'Resumed project', icon: IconDatabase, group: 'Projects' },
  'project.retried': { label: 'Retried provisioning', icon: IconDatabase, group: 'Projects' },
  'project.credentials_revealed': {
    label: 'Revealed database credentials',
    icon: IconKey,
    group: 'Projects',
  },
  'project.password_rotated': {
    label: 'Reset database password',
    icon: IconKey,
    group: 'Projects',
  },
  'project.api_keys_revealed': { label: 'Revealed service key', icon: IconKey, group: 'Projects' },
  'project.api_keys_rotated': { label: 'Rotated API keys', icon: IconKey, group: 'Projects' },
  'project.query_executed': { label: 'Ran a SQL query', icon: IconCode, group: 'Projects' },
  'table.rows_changed': { label: 'Changed table rows', icon: IconDatabase, group: 'Projects' },
  'table.created': { label: 'Created a table', icon: IconDatabase, group: 'Projects' },
  'table.altered': { label: 'Changed table structure', icon: IconDatabase, group: 'Projects' },
  'table.dropped': { label: 'Dropped a table', icon: IconDatabase, group: 'Projects' },
  'table.imported': { label: 'Imported table rows', icon: IconDatabase, group: 'Projects' },
  'table.exported': { label: 'Exported table rows', icon: IconDatabase, group: 'Projects' },
  'backup.created': { label: 'Started a backup', icon: IconDatabaseExport, group: 'Backups' },
  'backup.completed': { label: 'Backup completed', icon: IconDatabaseExport, group: 'Backups' },
  'backup.failed': { label: 'Backup failed', icon: IconDatabaseExport, group: 'Backups' },
  'backup.downloaded': { label: 'Downloaded a backup', icon: IconDatabaseExport, group: 'Backups' },
  'backup.deleted': { label: 'Deleted a backup', icon: IconDatabaseExport, group: 'Backups' },
  'backup.restore_started': {
    label: 'Started a restore',
    icon: IconDatabaseExport,
    group: 'Backups',
  },
  'backup.restore_completed': {
    label: 'Restore completed',
    icon: IconDatabaseExport,
    group: 'Backups',
  },
  'backup.restore_failed': { label: 'Restore failed', icon: IconDatabaseExport, group: 'Backups' },
  'backup.schedule_updated': {
    label: 'Updated the backup schedule',
    icon: IconDatabaseExport,
    group: 'Backups',
  },
  'export.created': { label: 'Started a data export', icon: IconFileExport, group: 'Backups' },
  'export.downloaded': {
    label: 'Downloaded a data export',
    icon: IconFileExport,
    group: 'Backups',
  },
  'bucket.created': { label: 'Created a bucket', icon: IconBucket, group: 'Storage' },
  'bucket.updated': { label: 'Updated a bucket', icon: IconBucket, group: 'Storage' },
  'bucket.policy_updated': {
    label: 'Updated bucket policies',
    icon: IconShieldCheck,
    group: 'Storage',
  },
  'storage.object_uploaded': {
    label: 'Uploaded a stored file',
    icon: IconBucket,
    group: 'Storage',
  },
  'storage.object_downloaded': {
    label: 'Downloaded stored files',
    icon: IconBucket,
    group: 'Storage',
  },
  'storage.signed_url_created': {
    label: 'Created a storage link',
    icon: IconKey,
    group: 'Storage',
  },
  'bucket.deleted': { label: 'Deleted a bucket', icon: IconBucket, group: 'Storage' },
  'storage.object_deleted': { label: 'Deleted a stored file', icon: IconBucket, group: 'Storage' },
  'storage.key_created': { label: 'Created a storage key', icon: IconBucket, group: 'Storage' },
  'archive.rule_created': { label: 'Created an archive rule', icon: IconDatabaseExport, group: 'Projects' },
  'archive.rule_updated': { label: 'Changed an archive rule', icon: IconDatabaseExport, group: 'Projects' },
  'archive.rule_deleted': { label: 'Deleted an archive rule', icon: IconDatabaseExport, group: 'Projects' },
  'archive.rule_paused': { label: 'Paused an archive rule', icon: IconDatabaseExport, group: 'Projects' },
  'archive.rule_resumed': { label: 'Resumed an archive rule', icon: IconDatabaseExport, group: 'Projects' },
  'archive.run_started': { label: 'Started an archive run', icon: IconDatabaseExport, group: 'Projects' },
  'archive.run_completed': { label: 'Finished an archive run', icon: IconDatabaseExport, group: 'Projects' },
  'archive.run_failed': { label: 'An archive run failed', icon: IconDatabaseExport, group: 'Projects' },
  'dataapi.enabled': { label: 'Enabled the Data API', icon: IconBolt, group: 'API' },
  'dataapi.disabled': { label: 'Disabled the Data API', icon: IconBolt, group: 'API' },
  'dataapi.settings_updated': { label: 'Changed Data API settings', icon: IconBolt, group: 'API' },
  'realtime.enabled': { label: 'Enabled Realtime', icon: IconBolt, group: 'API' },
  'realtime.disabled': { label: 'Disabled Realtime', icon: IconBolt, group: 'API' },
  'realtime.tables_updated': { label: 'Changed Realtime tables', icon: IconBolt, group: 'API' },
  'storage.key_revoked': { label: 'Revoked a storage key', icon: IconBucket, group: 'Storage' },
  'project.instance_missing': {
    label: 'Database instance missing on its node',
    icon: IconDatabase,
    group: 'Projects',
  },
  'project.password_mismatch': {
    label: 'Stored database password no longer works',
    icon: IconDatabase,
    group: 'Projects',
  },
  'project.drift_detected': {
    label: 'Database state differs from the platform record',
    icon: IconDatabase,
    group: 'Projects',
  },
  'project.delete_failed': {
    label: 'Project deletion failed (retrying)',
    icon: IconDatabase,
    group: 'Projects',
  },
};

/** Organization-level actions worth filtering by (auth.* entries are not org-scoped). */
export const ORG_AUDIT_FILTER_ACTIONS = (Object.keys(AUDIT_ACTION_DETAILS) as AuditAction[]).filter(
  (action) => !action.startsWith('auth.'),
);
