import Link from 'next/link';
import { Logo } from '@/components/brand/logo';

const LINKS = [
  { href: '/docs', label: 'Docs' },
  { href: '/status', label: 'Status' },
];

export function SiteFooter() {
  return (
    <footer className="border-t">
      <div className="max-w-content mx-auto flex flex-col gap-8 px-4 pt-10 pb-[max(2.5rem,env(safe-area-inset-bottom))] sm:px-6">
        <div className="flex flex-col gap-6 sm:flex-row sm:items-center sm:justify-between">
          <Logo />
          <nav aria-label="Footer" className="flex gap-6 text-sm">
            {LINKS.map((link) => (
              <Link
                key={link.href}
                href={link.href}
                className="text-muted-foreground hover:text-foreground transition-colors"
              >
                {link.label}
              </Link>
            ))}
          </nav>
        </div>
      </div>
    </footer>
  );
}
