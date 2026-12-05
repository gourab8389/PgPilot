import { ORG_ROLES, OrgRole } from '@pg-pilot/types';
import {
  invitationViolation,
  leaveViolation,
  MembershipViolation,
  removalViolation,
  roleChangeViolation,
} from './membership-rules';

const actor = (role: OrgRole) => ({ userId: 'actor', role });
const other = (role: OrgRole) => ({ userId: 'target', role });

describe('roleChangeViolation', () => {
  // Every [actor role, target role, new role] for a different user, with 2 owners present.
  // Expected values are written out literally from the rules, not computed.
  const table: [OrgRole, OrgRole, OrgRole, MembershipViolation | null][] = [
    // OWNER may change anyone else to anything.
    ['OWNER', 'OWNER', 'OWNER', null],
    ['OWNER', 'OWNER', 'ADMIN', null],
    ['OWNER', 'OWNER', 'DEVELOPER', null],
    ['OWNER', 'OWNER', 'VIEWER', null],
    ['OWNER', 'ADMIN', 'OWNER', null],
    ['OWNER', 'ADMIN', 'ADMIN', null],
    ['OWNER', 'ADMIN', 'DEVELOPER', null],
    ['OWNER', 'ADMIN', 'VIEWER', null],
    ['OWNER', 'DEVELOPER', 'OWNER', null],
    ['OWNER', 'DEVELOPER', 'ADMIN', null],
    ['OWNER', 'DEVELOPER', 'DEVELOPER', null],
    ['OWNER', 'DEVELOPER', 'VIEWER', null],
    ['OWNER', 'VIEWER', 'OWNER', null],
    ['OWNER', 'VIEWER', 'ADMIN', null],
    ['OWNER', 'VIEWER', 'DEVELOPER', null],
    ['OWNER', 'VIEWER', 'VIEWER', null],
    // ADMIN cannot touch OWNER/ADMIN, and cannot grant ADMIN/OWNER.
    ['ADMIN', 'OWNER', 'OWNER', 'admin_cannot_manage_privileged'],
    ['ADMIN', 'OWNER', 'ADMIN', 'admin_cannot_manage_privileged'],
    ['ADMIN', 'OWNER', 'DEVELOPER', 'admin_cannot_manage_privileged'],
    ['ADMIN', 'OWNER', 'VIEWER', 'admin_cannot_manage_privileged'],
    ['ADMIN', 'ADMIN', 'OWNER', 'admin_cannot_manage_privileged'],
    ['ADMIN', 'ADMIN', 'ADMIN', 'admin_cannot_manage_privileged'],
    ['ADMIN', 'ADMIN', 'DEVELOPER', 'admin_cannot_manage_privileged'],
    ['ADMIN', 'ADMIN', 'VIEWER', 'admin_cannot_manage_privileged'],
    ['ADMIN', 'DEVELOPER', 'OWNER', 'owner_required'],
    ['ADMIN', 'DEVELOPER', 'ADMIN', 'owner_required'],
    ['ADMIN', 'DEVELOPER', 'DEVELOPER', null],
    ['ADMIN', 'DEVELOPER', 'VIEWER', null],
    ['ADMIN', 'VIEWER', 'OWNER', 'owner_required'],
    ['ADMIN', 'VIEWER', 'ADMIN', 'owner_required'],
    ['ADMIN', 'VIEWER', 'DEVELOPER', null],
    ['ADMIN', 'VIEWER', 'VIEWER', null],
  ];

  it.each(table)('%s changing a %s to %s -> %s', (actorRole, targetRole, newRole, expected) => {
    expect(
      roleChangeViolation({
        actor: actor(actorRole),
        target: other(targetRole),
        newRole,
        ownerCount: 2,
      }),
    ).toBe(expected);
  });

  it.each(['DEVELOPER', 'VIEWER'] as const)('%s cannot change any role', (actorRole) => {
    for (const targetRole of ORG_ROLES) {
      for (const newRole of ORG_ROLES) {
        expect(
          roleChangeViolation({
            actor: actor(actorRole),
            target: other(targetRole),
            newRole,
            ownerCount: 2,
          }),
        ).toBe('missing_permission');
      }
    }
  });

  it.each(['OWNER', 'ADMIN'] as const)('%s cannot change their own role', (role) => {
    for (const newRole of ORG_ROLES) {
      expect(
        roleChangeViolation({ actor: actor(role), target: actor(role), newRole, ownerCount: 2 }),
      ).toBe('self_change');
    }
  });

  it.each(['ADMIN', 'DEVELOPER', 'VIEWER'] as const)(
    'refuses to demote the last OWNER to %s',
    (newRole) => {
      expect(
        roleChangeViolation({
          actor: actor('OWNER'),
          target: other('OWNER'),
          newRole,
          ownerCount: 1,
        }),
      ).toBe('last_owner');
    },
  );
});

describe('removalViolation', () => {
  const table: [OrgRole, OrgRole, number, MembershipViolation | null][] = [
    ['OWNER', 'OWNER', 2, null],
    ['OWNER', 'OWNER', 1, 'last_owner'],
    ['OWNER', 'ADMIN', 1, null],
    ['OWNER', 'DEVELOPER', 1, null],
    ['OWNER', 'VIEWER', 1, null],
    ['ADMIN', 'OWNER', 2, 'admin_cannot_manage_privileged'],
    ['ADMIN', 'ADMIN', 1, 'admin_cannot_manage_privileged'],
    ['ADMIN', 'DEVELOPER', 1, null],
    ['ADMIN', 'VIEWER', 1, null],
  ];

  it.each(table)(
    '%s removing a %s (owners: %d) -> %s',
    (actorRole, targetRole, owners, expected) => {
      expect(
        removalViolation({
          actor: actor(actorRole),
          target: other(targetRole),
          ownerCount: owners,
        }),
      ).toBe(expected);
    },
  );

  it.each(['DEVELOPER', 'VIEWER'] as const)('%s cannot remove anyone', (actorRole) => {
    for (const targetRole of ORG_ROLES) {
      expect(
        removalViolation({ actor: actor(actorRole), target: other(targetRole), ownerCount: 2 }),
      ).toBe('missing_permission');
    }
  });

  it.each(['OWNER', 'ADMIN'] as const)(
    '%s cannot remove themselves (they leave instead)',
    (role) => {
      expect(removalViolation({ actor: actor(role), target: actor(role), ownerCount: 2 })).toBe(
        'self_remove',
      );
    },
  );
});

describe('leaveViolation', () => {
  it('blocks the last OWNER from leaving', () => {
    expect(leaveViolation({ role: 'OWNER', ownerCount: 1 })).toBe('last_owner');
  });

  it('lets an OWNER leave when another owner remains', () => {
    expect(leaveViolation({ role: 'OWNER', ownerCount: 2 })).toBeNull();
  });

  it.each(['ADMIN', 'DEVELOPER', 'VIEWER'] as const)('lets a %s leave', (role) => {
    expect(leaveViolation({ role, ownerCount: 1 })).toBeNull();
  });
});

describe('invitationViolation', () => {
  const table: [OrgRole, OrgRole, MembershipViolation | null][] = [
    ['OWNER', 'OWNER', 'owner_not_invitable'],
    ['OWNER', 'ADMIN', null],
    ['OWNER', 'DEVELOPER', null],
    ['OWNER', 'VIEWER', null],
    ['ADMIN', 'OWNER', 'owner_not_invitable'],
    ['ADMIN', 'ADMIN', 'owner_required'],
    ['ADMIN', 'DEVELOPER', null],
    ['ADMIN', 'VIEWER', null],
  ];

  it.each(table)('%s inviting a %s -> %s', (actorRole, invitedRole, expected) => {
    expect(invitationViolation({ actorRole, invitedRole })).toBe(expected);
  });

  it.each(['DEVELOPER', 'VIEWER'] as const)('%s cannot invite', (actorRole) => {
    for (const invitedRole of ORG_ROLES) {
      expect(invitationViolation({ actorRole, invitedRole })).toBe('missing_permission');
    }
  });
});
