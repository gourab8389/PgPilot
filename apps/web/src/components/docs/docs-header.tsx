'use client';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { Logo } from '@/components/brand/logo';
import { ThemeSwitcher } from '@/components/theme/theme-switcher';
import { DocsSearch } from './docs-search';
import { DocsNav } from './docs-nav';
export function DocsHeader() {
  const [open, setOpen] = useState(false);
  const drawer = useRef<HTMLDivElement>(null),
    toggle = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const before = document.body.style.overflow;
    const restoreFocus = toggle.current;
    document.body.style.overflow = 'hidden';
    drawer.current?.querySelector<HTMLButtonElement>('button')?.focus();
    return () => {
      document.body.style.overflow = before;
      restoreFocus?.focus();
    };
  }, [open]);
  return (
    <>
      <header className="docs-header">
        <div className="docs-header-inner">
          <button
            ref={toggle}
            type="button"
            className="docs-mobile-toggle"
            onClick={() => setOpen(true)}
            aria-label="Open documentation navigation"
            aria-expanded={open}
          >
            <svg
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              aria-hidden="true"
            >
              <path d="M4 6h16M4 12h16M4 18h16" />
            </svg>
          </button>
          <Logo />
          <span className="docs-header-label">Documentation</span>
          <label className="docs-version">
            {' '}
            <span className="sr-only">Documentation version</span>
            <select aria-label="Documentation version" defaultValue="beta">
              <option value="beta">0.1 beta</option>
            </select>
          </label>
          <div className="docs-header-search">
            <DocsSearch />
          </div>
          <ThemeSwitcher />
          <Link className="docs-dashboard-link" href="/dashboard" prefetch={false}>
            Dashboard
          </Link>
        </div>
      </header>
      {open && (
        <div
          className="docs-drawer-overlay"
          onClick={(e) => {
            if (e.target === e.currentTarget) setOpen(false);
          }}
        >
          <div
            ref={drawer}
            className="docs-drawer"
            role="dialog"
            aria-modal="true"
            aria-label="Documentation navigation"
            onKeyDown={(e) => {
              if (e.key === 'Escape') setOpen(false);
              if (e.key === 'Tab') {
                const nodes = drawer.current?.querySelectorAll<HTMLElement>('button,a,select');
                if (nodes?.length) {
                  const first = nodes[0],
                    last = nodes[nodes.length - 1];
                  if (e.shiftKey && document.activeElement === first) {
                    e.preventDefault();
                    last?.focus();
                  } else if (!e.shiftKey && document.activeElement === last) {
                    e.preventDefault();
                    first?.focus();
                  }
                }
              }
            }}
          >
            <button type="button" className="docs-close-drawer" onClick={() => setOpen(false)}>
              Close navigation
            </button>
            <DocsNav onNavigate={() => setOpen(false)} />
            <Link href="/dashboard" prefetch={false} onClick={() => setOpen(false)}>
              Dashboard
            </Link>
          </div>
        </div>
      )}
    </>
  );
}
