import { ORG_ROLES, PERMISSIONS, ROLE_PERMISSIONS, roleHasPermission } from '@pg-pilot/types';

describe('ROLE_PERMISSIONS', () => {
  it('gives OWNER every permission', () => {
    expect([...ROLE_PERMISSIONS.OWNER].sort()).toEqual([...PERMISSIONS].sort());
  });

  it('gives ADMIN everything except org.delete and org.transfer', () => {
    expect([...ROLE_PERMISSIONS.ADMIN].sort()).toEqual(
      PERMISSIONS.filter((p) => p !== 'org.delete' && p !== 'org.transfer').sort(),
    );
  });

  it('gives DEVELOPER read access plus project create/read/update and queries', () => {
    expect([...ROLE_PERMISSIONS.DEVELOPER].sort()).toEqual(
      [
        'org.read',
        'member.read',
        'project.create',
        'project.read',
        'project.update',
        'project.credentials.read',
        'transfer.read',
        'archive.read',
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
      ].sort(),
    );
  });

  it('gives VIEWER read-only access', () => {
    expect([...ROLE_PERMISSIONS.VIEWER].sort()).toEqual(
      [
        'org.read',
        'member.read',
        'project.read',
        'query.read',
        'storage.read',
        'dataapi.read',
        'realtime.read',
      ].sort(),
    );
  });

  it('only grants known permissions, without duplicates', () => {
    for (const role of ORG_ROLES) {
      const granted = ROLE_PERMISSIONS[role];
      expect(new Set(granted).size).toBe(granted.length);
      for (const permission of granted) expect(PERMISSIONS).toContain(permission);
    }
  });

  it.each([
    ['OWNER', 'schema.manage', true],
    ['ADMIN', 'schema.manage', true],
    ['DEVELOPER', 'schema.manage', true],
    ['VIEWER', 'schema.manage', false],
    ['OWNER', 'project.quota.manage', true],
    ['ADMIN', 'project.quota.manage', true],
    ['DEVELOPER', 'project.quota.manage', false],
    ['VIEWER', 'project.quota.manage', false],
    ['OWNER', 'transfer.create', true],
    ['ADMIN', 'transfer.move', true],
    ['DEVELOPER', 'transfer.read', true],
    ['DEVELOPER', 'transfer.create', false],
    ['DEVELOPER', 'transfer.move', false],
    ['VIEWER', 'transfer.read', false],
    ['ADMIN', 'dataapi.manage', true],
    ['DEVELOPER', 'dataapi.manage', false],
    ['DEVELOPER', 'dataapi.read', true],
    ['VIEWER', 'realtime.read', true],
    ['VIEWER', 'realtime.manage', false],
    ['OWNER', 'storage.keys.manage', true],
    ['ADMIN', 'storage.keys.manage', true],
    ['ADMIN', 'storage.delete', true],
    ['DEVELOPER', 'storage.write', true],
    ['DEVELOPER', 'storage.delete', false],
    ['DEVELOPER', 'storage.keys.manage', false],
    ['VIEWER', 'storage.read', true],
    ['VIEWER', 'storage.write', false],
    ['OWNER', 'org.delete', true],
    ['ADMIN', 'org.delete', false],
    ['ADMIN', 'org.transfer', false],
    ['ADMIN', 'member.invite', true],
    ['DEVELOPER', 'member.invite', false],
    ['DEVELOPER', 'project.delete', false],
    ['VIEWER', 'query.write', false],
    ['VIEWER', 'query.read', true],
    ['OWNER', 'project.credentials.rotate', true],
    ['ADMIN', 'project.credentials.read', true],
    ['ADMIN', 'project.credentials.rotate', true],
    ['DEVELOPER', 'project.credentials.read', true],
    ['DEVELOPER', 'project.credentials.rotate', false],
    ['VIEWER', 'project.credentials.read', false],
    ['VIEWER', 'project.credentials.rotate', false],
    ['OWNER', 'backup.restore', true],
    ['ADMIN', 'backup.download', true],
    ['ADMIN', 'backup.schedule', true],
    ['DEVELOPER', 'backup.create', true],
    ['DEVELOPER', 'backup.read', true],
    ['DEVELOPER', 'export.download', true],
    ['DEVELOPER', 'backup.download', false],
    ['DEVELOPER', 'backup.delete', false],
    ['DEVELOPER', 'backup.restore', false],
    ['DEVELOPER', 'backup.schedule', false],
    ['VIEWER', 'backup.read', false],
    ['VIEWER', 'backup.create', false],
    ['VIEWER', 'export.create', false],
    ['VIEWER', 'export.download', false],
  ] as const)('roleHasPermission(%s, %s) is %s', (role, permission, expected) => {
    expect(roleHasPermission(role, permission)).toBe(expected);
  });
});
