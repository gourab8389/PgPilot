import type { OrgRole } from '@pg-pilot/types';

export function roleLabel(role: OrgRole): string {
  return role.charAt(0) + role.slice(1).toLowerCase();
}
