import type { Metadata } from 'next';
import { OrgStorage } from '@/components/org/org-storage';

export const metadata: Metadata = { title: 'Storage' };

export default async function Page({ params }: { params: Promise<{ orgSlug: string }> }) {
  const { orgSlug } = await params;
  return <OrgStorage orgSlug={orgSlug} />;
}
