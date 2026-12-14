import type { Metadata } from 'next';
import { QueryWorkbench } from '@/components/projects/query/query-workbench';

export const metadata: Metadata = { title: 'Query editor' };

export default async function Page({
  params,
}: {
  params: Promise<{ orgSlug: string; projectSlug: string }>;
}) {
  const { orgSlug, projectSlug } = await params;
  return <QueryWorkbench orgSlug={orgSlug} projectSlug={projectSlug} />;
}
