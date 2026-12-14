import type { Metadata } from 'next';
import { OrgOverview } from '@/components/dashboard/overview';

export const metadata: Metadata = { title: 'Overview' };

export default async function OrgOverviewPage({
  params,
}: {
  params: Promise<{ orgSlug: string }>;
}) {
  const { orgSlug } = await params;
  return <OrgOverview orgSlug={orgSlug} />;
}
