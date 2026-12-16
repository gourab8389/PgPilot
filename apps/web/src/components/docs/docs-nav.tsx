'use client';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import data from '@/lib/docs/navigation.json';
export function DocsNav({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname();
  return (
    <nav aria-label="Documentation navigation">
      {data.sections.map((section) => {
        const pages = data.pages.filter((p) => p.section === section);
        if (!pages.length) return null;
        return (
          <section className="docs-nav-section" key={section}>
            <h2>{section}</h2>
            <ul>
              {pages.map((page) => (
                <li key={page.url}>
                  <a
                    href={page.url}
                    aria-current={pathname === page.url ? 'page' : undefined}
                    onClick={onNavigate}
                  >
                    {page.title}
                  </a>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </nav>
  );
}
export function OnThisPage({ items }: { items: { id: string; text?: string; label?: string }[] }) {
  const [active, setActive] = useState(items[0]?.id ?? '');
  useEffect(() => {
    const update = () => {
      const elements = items
        .map((item) => document.getElementById(item.id))
        .filter((el): el is HTMLElement => !!el);
      const bottom =
        window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 8;
      const current = bottom
        ? elements.at(-1)
        : (elements.filter((el) => el.getBoundingClientRect().top <= 160).at(-1) ?? elements[0]);
      if (current) setActive(current.id);
    };
    update();
    window.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    return () => {
      window.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, [items]);
  return (
    <nav aria-label="On this page">
      <p className="docs-toc-title">On this page</p>
      <ul>
        {items.map((item) => (
          <li key={item.id}>
            <a href={`#${item.id}`} aria-current={active === item.id ? 'location' : undefined}>
              {item.text ?? item.label}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
