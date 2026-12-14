import type { Metadata } from 'next';
import { ProjectOverview } from '@/components/projects/project-overview';

export const metadata: Metadata = { title: 'Project' };

export default async function Page({
  params,
}: {
  params: Promise<{ orgSlug: string; projectSlug: string }>;
}) {
  const { orgSlug, projectSlug } = await params;
  return <ProjectOverview orgSlug={orgSlug} projectSlug={projectSlug} />;
}
