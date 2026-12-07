import { StatePanel } from '@/components/states/states';
import type { DashboardNavItem } from './nav-items';

/** Empty state for dashboard sections that are not built yet. */
export function ComingSoon({ item, description }: { item: DashboardNavItem; description: string }) {
  return (
    <StatePanel
      icon={<item.icon className="size-6" aria-hidden="true" />}
      title={`${item.label} is coming soon`}
      description={description}
    />
  );
}
