import type { Metadata } from 'next';
import { ProjectBackups } from '@/components/projects/backups/project-backups';

export const metadata: Metadata = { title: 'Backups' };

export default async function Page({
  params,
}: {
  params: Promise<{ orgSlug: string; projectSlug: string }>;
}) {
  const { orgSlug, projectSlug } = await params;
  return <ProjectBackups orgSlug={orgSlug} projectSlug={projectSlug} />;
}
