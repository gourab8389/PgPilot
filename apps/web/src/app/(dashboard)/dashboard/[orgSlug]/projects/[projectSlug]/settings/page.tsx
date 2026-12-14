import type { Metadata } from 'next';
import { ProjectSettings } from '@/components/projects/project-settings';

export const metadata: Metadata = { title: 'Project settings' };

export default async function Page({
  params,
}: {
  params: Promise<{ orgSlug: string; projectSlug: string }>;
}) {
  const { orgSlug, projectSlug } = await params;
  return <ProjectSettings orgSlug={orgSlug} projectSlug={projectSlug} />;
}
