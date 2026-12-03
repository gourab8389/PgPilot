import { ORG_ROLES, roleHasPermission, type OrgRole } from './permissions.js';

/**
 * Pure role-hierarchy rules. They return the first broken rule (or null) so they can be
 * unit-tested exhaustively. The API turns violations into HTTP errors; the web app uses them to
 * offer only the actions the caller may take.
 */
export type MembershipViolation =
  | 'missing_permission'
  | 'self_change'
  | 'self_remove'
  | 'admin_cannot_manage_privileged'
  | 'owner_required'
  | 'owner_not_invitable'
  | 'last_owner';

export interface Member {
  userId: string;
  role: OrgRole;
}

const PRIVILEGED: ReadonlySet<OrgRole> = new Set<OrgRole>(['OWNER', 'ADMIN']);

/**
 * - nobody changes their own role
 * - ADMIN cannot modify an OWNER or another ADMIN
 * - only OWNER grants or revokes ADMIN / OWNER
 * - the organization keeps at least one OWNER
 */
export function roleChangeViolation(args: {
  actor: Member;
  target: Member;
  newRole: OrgRole;
  ownerCount: number;
}): MembershipViolation | null {
  const { actor, target, newRole, ownerCount } = args;
  if (!roleHasPermission(actor.role, 'member.update_role')) return 'missing_permission';
  if (actor.userId === target.userId) return 'self_change';
  if (actor.role === 'ADMIN' && PRIVILEGED.has(target.role)) {
    return 'admin_cannot_manage_privileged';
  }
  if ((PRIVILEGED.has(newRole) || PRIVILEGED.has(target.role)) && actor.role !== 'OWNER') {
    return 'owner_required';
  }
  if (target.role === 'OWNER' && newRole !== 'OWNER' && ownerCount <= 1) return 'last_owner';
  return null;
}

/** Same hierarchy as role changes; removing yourself goes through "leave" instead. */
export function removalViolation(args: {
  actor: Member;
  target: Member;
  ownerCount: number;
}): MembershipViolation | null {
  const { actor, target, ownerCount } = args;
  if (!roleHasPermission(actor.role, 'member.remove')) return 'missing_permission';
  if (actor.userId === target.userId) return 'self_remove';
  if (actor.role === 'ADMIN' && PRIVILEGED.has(target.role)) {
    return 'admin_cannot_manage_privileged';
  }
  if (PRIVILEGED.has(target.role) && actor.role !== 'OWNER') return 'owner_required';
  if (target.role === 'OWNER' && ownerCount <= 1) return 'last_owner';
  return null;
}

/** Any member may leave, except the last OWNER. */
export function leaveViolation(args: {
  role: OrgRole;
  ownerCount: number;
}): MembershipViolation | null {
  return args.role === 'OWNER' && args.ownerCount <= 1 ? 'last_owner' : null;
}

/** Invitations never grant OWNER, and only an OWNER may invite an ADMIN. */
export function invitationViolation(args: {
  actorRole: OrgRole;
  invitedRole: OrgRole;
}): MembershipViolation | null {
  const { actorRole, invitedRole } = args;
  if (!roleHasPermission(actorRole, 'member.invite')) return 'missing_permission';
  if (invitedRole === 'OWNER') return 'owner_not_invitable';
  if (invitedRole === 'ADMIN' && actorRole !== 'OWNER') return 'owner_required';
  return null;
}

/** Roles the actor may give the target (excluding the target's current role). */
export function assignableRoles(args: {
  actor: Member;
  target: Member;
  ownerCount: number;
}): OrgRole[] {
  return ORG_ROLES.filter(
    (newRole) => newRole !== args.target.role && roleChangeViolation({ ...args, newRole }) === null,
  );
}

/** Roles the actor may grant by invitation. */
export function invitableRoles(actorRole: OrgRole): OrgRole[] {
  return ORG_ROLES.filter(
    (invitedRole) => invitationViolation({ actorRole, invitedRole }) === null,
  );
}
