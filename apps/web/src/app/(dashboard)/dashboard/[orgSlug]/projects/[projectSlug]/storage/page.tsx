import type { Metadata } from 'next';
import { ProjectStorage } from '@/components/projects/storage/project-storage';

export const metadata: Metadata = { title: 'Storage' };

export default async function Page({
  params,
}: {
  params: Promise<{ orgSlug: string; projectSlug: string }>;
}) {
  const { orgSlug, projectSlug } = await params;
  return <ProjectStorage orgSlug={orgSlug} projectSlug={projectSlug} />;
}
