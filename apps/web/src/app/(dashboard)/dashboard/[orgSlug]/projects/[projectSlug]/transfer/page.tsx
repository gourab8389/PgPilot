import type { Metadata } from 'next';
import { ProjectTransfer } from '@/components/projects/transfer/project-transfer';
export const metadata: Metadata = { title: 'Transfer' };
export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ orgSlug: string; projectSlug: string }>;
  searchParams: Promise<{ run?: string }>;
}) {
  const { orgSlug, projectSlug } = await params;
  const { run } = await searchParams;
  return (
    <ProjectTransfer
      orgSlug={orgSlug}
      projectSlug={projectSlug}
      initialJobId={run && /^[0-9a-f-]{36}$/i.test(run) ? run : undefined}
    />
  );
}
