import type { Metadata } from 'next';
import { ProjectApi } from '@/components/projects/api/project-api';

export const metadata: Metadata = { title: 'API' };

export default async function Page({
  params,
}: {
  params: Promise<{ orgSlug: string; projectSlug: string }>;
}) {
  const { orgSlug, projectSlug } = await params;
  return <ProjectApi orgSlug={orgSlug} projectSlug={projectSlug} />;
}
