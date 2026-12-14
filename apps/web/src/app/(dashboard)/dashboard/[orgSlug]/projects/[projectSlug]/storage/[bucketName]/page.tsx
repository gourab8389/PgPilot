import type { Metadata } from 'next';
import { FileBrowser } from '@/components/projects/storage/file-browser';

export const metadata: Metadata = { title: 'Files' };

export default async function Page({
  params,
}: {
  params: Promise<{ orgSlug: string; projectSlug: string; bucketName: string }>;
}) {
  const { orgSlug, projectSlug, bucketName } = await params;
  return <FileBrowser orgSlug={orgSlug} projectSlug={projectSlug} bucketName={bucketName} />;
}
