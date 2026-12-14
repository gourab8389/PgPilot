import { assignableRoles, invitableRoles } from '@pg-pilot/types';
import { describe, expect, it } from 'vitest';

/** The members page offers exactly these choices (rules shared with the API). */
describe('role choices in the UI', () => {
  const owner = { userId: 'me', role: 'OWNER' as const };
  const admin = { userId: 'me', role: 'ADMIN' as const };
  const developer = { userId: 'me', role: 'DEVELOPER' as const };

  it('lets an OWNER assign any other role to another member', () => {
    expect(
      assignableRoles({ actor: owner, target: { userId: 'x', role: 'VIEWER' }, ownerCount: 1 }),
    ).toEqual(['OWNER', 'ADMIN', 'DEVELOPER']);
  });

  it('limits an ADMIN to DEVELOPER and VIEWER, and nothing for owners or admins', () => {
    expect(
      assignableRoles({ actor: admin, target: { userId: 'x', role: 'VIEWER' }, ownerCount: 1 }),
    ).toEqual(['DEVELOPER']);
    expect(
      assignableRoles({ actor: admin, target: { userId: 'x', role: 'OWNER' }, ownerCount: 2 }),
    ).toEqual([]);
  });

  it('offers nothing for your own row or to a DEVELOPER', () => {
    expect(assignableRoles({ actor: owner, target: owner, ownerCount: 1 })).toEqual([]);
    expect(
      assignableRoles({ actor: developer, target: { userId: 'x', role: 'VIEWER' }, ownerCount: 1 }),
    ).toEqual([]);
  });

  it('never lets anyone invite an OWNER, and only owners invite admins', () => {
    expect(invitableRoles('OWNER')).toEqual(['ADMIN', 'DEVELOPER', 'VIEWER']);
    expect(invitableRoles('ADMIN')).toEqual(['DEVELOPER', 'VIEWER']);
    expect(invitableRoles('VIEWER')).toEqual([]);
  });
});
