'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { PageSkeleton } from '@/components/states/states';
import { useSession } from '@/lib/auth/session';

/** /dashboard has no content of its own: it forwards to the user's personal organization. */
export default function DashboardIndexPage() {
  const router = useRouter();
  const { user, memberships, isLoading } = useSession();

  useEffect(() => {
    if (isLoading) return;
    if (!user) {
      router.replace('/login?returnTo=%2Fdashboard');
      return;
    }
    const target = memberships.find((m) => m.organization.type === 'PERSONAL') ?? memberships[0];
    if (target) router.replace(`/dashboard/${target.organization.slug}`);
  }, [isLoading, user, memberships, router]);

  return <PageSkeleton />;
}
