import type { Metadata } from 'next';
import { ProjectArchive } from '@/components/projects/archive/project-archive';
export const metadata: Metadata = { title: 'Archive' };
export default async function Page({
  params,
}: {
  params: Promise<{ orgSlug: string; projectSlug: string }>;
}) {
  const { orgSlug, projectSlug } = await params;
  return <ProjectArchive orgSlug={orgSlug} projectSlug={projectSlug} />;
}
