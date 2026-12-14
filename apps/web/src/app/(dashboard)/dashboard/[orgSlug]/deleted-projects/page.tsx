import type { Metadata } from 'next';
import { DeletedProjects } from '@/components/org/deleted-projects';

export const metadata: Metadata = { title: 'Deleted projects' };

export default async function Page({ params }: { params: Promise<{ orgSlug: string }> }) {
  const { orgSlug } = await params;
  return <DeletedProjects orgSlug={orgSlug} />;
}
