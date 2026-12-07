import type { Metadata } from 'next';
import { Geist, JetBrains_Mono } from 'next/font/google';
import { Providers } from '@/components/providers';
import { ACCENT_RESTORE_SCRIPT, DEFAULT_ACCENT } from '@/lib/theme/accents';
import './globals.css';

const sans = Geist({ subsets: ['latin'], variable: '--font-geist-sans', display: 'swap' });
const mono = JetBrains_Mono({
  subsets: ['latin'],
  variable: '--font-jetbrains-mono',
  display: 'swap',
});

export const metadata: Metadata = {
  title: { default: 'PG Pilot', template: '%s · PG Pilot' },
  description: 'A managed PostgreSQL platform',
  icons: { icon: { url: '/pg-pilot.svg', type: 'image/svg+xml', sizes: 'any' } },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  // Public docs can prerender. The inline script restores validated preferences before paint.
  const accent = DEFAULT_ACCENT;

  return (
    <html
      lang="en"
      data-accent={accent}
      className={`${sans.variable} ${mono.variable}`}
      suppressHydrationWarning
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: ACCENT_RESTORE_SCRIPT }} />
      </head>
      <body className="min-h-svh font-sans antialiased">
        <Providers accent={accent}>{children}</Providers>
      </body>
    </html>
  );
}
