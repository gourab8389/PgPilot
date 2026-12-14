import type { Metadata } from 'next';
import { AuditLog } from '@/components/org/audit-log';

export const metadata: Metadata = { title: 'Audit log' };

export default async function Page({ params }: { params: Promise<{ orgSlug: string }> }) {
  const { orgSlug } = await params;
  return <AuditLog orgSlug={orgSlug} />;
}
