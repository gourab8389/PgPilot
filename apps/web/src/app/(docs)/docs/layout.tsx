import type { Metadata } from 'next';
import { DocsHeader } from '@/components/docs/docs-header';
import { DocsNav } from '@/components/docs/docs-nav';
import { SiteFooter } from '@/components/marketing/site-footer';
import './docs.css';
export const metadata: Metadata = {
  title: { default: 'Documentation', template: '%s | PG Pilot Docs' },
  robots: { index: true, follow: true },
};
export default function DocsLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="docs-site">
      <a className="docs-skip" href="#docs-content">
        Skip to content
      </a>
      <DocsHeader />
      <div className="docs-shell">
        <aside className="docs-sidebar" aria-label="Documentation sections">
          <DocsNav />
        </aside>
        <main id="docs-content" className="docs-main">
          {children}
        </main>
      </div>
      <SiteFooter />
    </div>
  );
}
