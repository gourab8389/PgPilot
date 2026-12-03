/**
 * Organization roles and the permissions each one grants. This is the single source of truth,
 * shared by the API (enforcement) and the web app (showing or hiding actions).
 */

/** Organization roles, from most to least privileged. */
export const ORG_ROLES = ['OWNER', 'ADMIN', 'DEVELOPER', 'VIEWER'] as const;
export type OrgRole = (typeof ORG_ROLES)[number];

export const PERMISSIONS = [
  'org.read',
  'org.update',
  'org.delete',
  'org.transfer',
  'member.read',
  'member.invite',
  'member.update_role',
  'member.remove',
  'invitation.manage',
  'audit.read',
  'project.create',
  'project.read',
  'project.quota.manage',
  'transfer.read',
  'transfer.create',
  'transfer.move',
  'archive.read',
  'archive.manage',
  'project.update',
  'project.delete',
  'project.credentials.read',
  'project.credentials.rotate',
  'query.read',
  'query.write',
  'schema.manage',
  'backup.read',
  'backup.create',
  'backup.download',
  'backup.delete',
  'backup.restore',
  'backup.schedule',
  'export.create',
  'export.download',
  'storage.read',
  'storage.write',
  'storage.delete',
  'storage.keys.manage',
  'storage.policy.manage',
  'dataapi.read',
  'dataapi.manage',
  'realtime.read',
  'realtime.manage',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const OWNER_ONLY: readonly Permission[] = ['org.delete', 'org.transfer'];

export const ROLE_PERMISSIONS: Readonly<Record<OrgRole, readonly Permission[]>> = {
  OWNER: PERMISSIONS,
  ADMIN: PERMISSIONS.filter((permission) => !OWNER_ONLY.includes(permission)),
  DEVELOPER: [
    'archive.read',
    'transfer.read',
    'org.read',
    'member.read',
    'project.create',
    'project.read',
    'project.update',
    'project.credentials.read',
    'query.read',
    'query.write',
    'schema.manage',
    'backup.read',
    'backup.create',
    'export.create',
    'export.download',
    'storage.read',
    'storage.write',
    'dataapi.read',
    'realtime.read',
  ],
  VIEWER: [
    'org.read',
    'member.read',
    'project.read',
    'query.read',
    'storage.read',
    'dataapi.read',
    'realtime.read',
  ],
};

export function roleHasPermission(role: OrgRole, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].includes(permission);
}
