'use client';
import { ThemeProvider } from 'next-themes';
import type { ReactNode } from 'react';
import { AccentProvider } from '@/components/theme/accent-provider';
import type { Accent } from '@/lib/theme/accents';
export function Providers({ accent, children }: { accent: Accent; children: ReactNode }) {
  return (
    <ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
      <AccentProvider initialAccent={accent}>{children}</AccentProvider>
    </ThemeProvider>
  );
}
