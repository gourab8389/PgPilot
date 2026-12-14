import type { Metadata } from 'next';
import { ProjectConnect } from '@/components/projects/connect/project-connect';

export const metadata: Metadata = { title: 'Connect' };

export default async function Page({
  params,
}: {
  params: Promise<{ orgSlug: string; projectSlug: string }>;
}) {
  const { orgSlug, projectSlug } = await params;
  return <ProjectConnect orgSlug={orgSlug} projectSlug={projectSlug} />;
}
