import type { Metadata } from 'next';
import { OrgSettings } from '@/components/org/org-settings';

export const metadata: Metadata = { title: 'Settings' };

export default async function Page({ params }: { params: Promise<{ orgSlug: string }> }) {
  const { orgSlug } = await params;
  return <OrgSettings orgSlug={orgSlug} />;
}
