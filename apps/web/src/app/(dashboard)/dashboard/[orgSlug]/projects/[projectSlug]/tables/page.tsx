import type { Metadata } from 'next';
import { TableEditor } from '@/components/projects/tables/table-editor';
export const metadata: Metadata = { title: 'Table Editor' };
export default async function Page({
  params,
}: {
  params: Promise<{ orgSlug: string; projectSlug: string }>;
}) {
  const { orgSlug, projectSlug } = await params;
  return <TableEditor orgSlug={orgSlug} projectSlug={projectSlug} />;
}
