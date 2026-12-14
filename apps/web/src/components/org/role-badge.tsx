import type { OrgRole } from '@pg-pilot/types';
import { roleLabel } from '@/components/dashboard/role';
import { Badge } from '@/components/ui/badge';

const VARIANTS: Record<OrgRole, 'default' | 'secondary' | 'outline'> = {
  OWNER: 'default',
  ADMIN: 'secondary',
  DEVELOPER: 'outline',
  VIEWER: 'outline',
};

export function RoleBadge({ role }: { role: OrgRole }) {
  return <Badge variant={VARIANTS[role]}>{roleLabel(role)}</Badge>;
}
