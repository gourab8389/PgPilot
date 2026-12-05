import { roleHasPermission, type OrgRole } from '@pg-pilot/types';
it.each<[OrgRole, boolean]>([['OWNER', true], ['ADMIN', true], ['DEVELOPER', false], ['VIEWER', false]])('%s policy administration = %s', (role, allowed) => {
  expect(roleHasPermission(role, 'storage.policy.manage')).toBe(allowed);
});
