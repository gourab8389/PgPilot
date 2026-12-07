'use client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { Toaster } from '@/components/ui/sonner';
import { TooltipProvider } from '@/components/ui/tooltip';
import { SessionExpiryHandler } from '@/lib/auth/session';
/** Data and session providers are needed by account/dashboard routes only. */
export function AppProviders({ children }: { children: ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: { staleTime: 30000, retry: false, refetchOnWindowFocus: false },
        },
      }),
  );
  return (
    <QueryClientProvider client={queryClient}>
      <SessionExpiryHandler />
      <TooltipProvider delayDuration={200}>
        {children}
        <Toaster closeButton position="top-right" />
      </TooltipProvider>
    </QueryClientProvider>
  );
}
