'use client';
import { useEffect, useId, useRef, useState } from 'react';
import type MiniSearch from 'minisearch';
import { searchVersion } from '@/lib/docs/navigation.json';
type Hit = {
  id: string;
  title: string;
  url: string;
  section: string;
  description: string;
  text: string;
};
let cached: MiniSearch<Hit> | null = null;
let raw: Promise<string> | null = null;
async function preload() {
  if (!raw)
    raw = (async () => {
      try {
        const response = await fetch('/docs-search.json?v=' + searchVersion, {
          cache: 'force-cache',
        });
        if (!response.ok) throw new Error('index');
        const value = await response.text();
        await import('minisearch');
        try {
          localStorage.setItem('spx-docs-search-v1', value);
        } catch {
          /* Optional offline storage. */
        }
        return value;
      } catch {
        const value = localStorage.getItem('spx-docs-search-v1');
        if (!value) throw new Error('Search index unavailable. Connect once to cache it.');
        return value;
      }
    })().catch((error) => {
      raw = null;
      throw error;
    });
  return raw;
}
async function load() {
  if (cached) return cached;
  const [value, { default: MiniSearch }] = await Promise.all([preload(), import('minisearch')]);
  cached = MiniSearch.loadJSON(value, {
    fields: ['title', 'text'],
    storeFields: ['title', 'url', 'section', 'description', 'text'],
  });
  return cached;
}
export function DocsSearch() {
  const [open, setOpen] = useState(false),
    [query, setQuery] = useState(''),
    [index, setIndex] = useState<MiniSearch<Hit> | null>(cached),
    [error, setError] = useState(''),
    [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null),
    trigger = useRef<HTMLButtonElement>(null),
    dialog = useRef<HTMLDivElement>(null);
  const id = useId();
  useEffect(() => {
    void preload().catch(() => {
      /* Search retries on demand. */
    });
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setActive(0);
        void load()
          .then(setIndex)
          .catch((e) => setError(e.message));
        setOpen((value) => !value);
      }
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, []);
  useEffect(() => {
    if (!open) return;
    const old = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const restoreFocus = trigger.current;
    input.current?.focus();
    return () => {
      document.body.style.overflow = old;
      restoreFocus?.focus();
    };
  }, [open]);
  const hits =
    query.trim() && index
      ? index
          .search(query, { prefix: true, fuzzy: 0.15, boost: { title: 3 }, combineWith: 'AND' })
          .slice(0, 8)
      : [];
  const snippet = (text: string) => {
    const at = text.toLowerCase().indexOf((query.trim().split(/\s+/)[0] ?? '').toLowerCase());
    const start = Math.max(0, at - 45);
    return (start ? '...' : '') + text.slice(start, start + 170) + '...';
  };
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="docs-search-trigger"
        aria-haspopup="dialog"
        onClick={() => {
          setActive(0);
          void load()
            .then(setIndex)
            .catch((e) => setError(e.message));
          setOpen(true);
        }}
      >
        <span>Search documentation</span> <kbd>Ctrl K</kbd>
      </button>
      {open && (
        <div
          className="docs-search-overlay"
          onClick={(e) => {
            if (e.target === e.currentTarget) setOpen(false);
          }}
        >
          <div
            ref={dialog}
            role="dialog"
            aria-modal="true"
            aria-labelledby={`${id}-title`}
            className="docs-search-dialog"
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setOpen(false);
                return;
              }
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActive((i) => Math.min(i + 1, hits.length - 1));
              }
              if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActive((i) => Math.max(0, i - 1));
              }
              if (e.key === 'Enter' && hits[active] && e.target === input.current) {
                window.location.assign(String(hits[active].url));
              }
              if (e.key === 'Tab') {
                const items = dialog.current?.querySelectorAll<HTMLElement>('input,button,a');
                if (items?.length) {
                  const first = items[0],
                    last = items[items.length - 1];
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
            <div className="docs-search-heading">
              <h2 id={`${id}-title`}>Search documentation</h2>
              <button type="button" onClick={() => setOpen(false)} aria-label="Close search">
                Esc
              </button>
            </div>
            <label className="sr-only" htmlFor={`${id}-input`}>
              Search query
            </label>
            <input
              id={`${id}-input`}
              ref={input}
              type="search"
              value={query}
              placeholder="Search guides, concepts and API methods"
              onChange={(e) => {
                setQuery(e.target.value);
                setActive(0);
              }}
              aria-controls={`${id}-results`}
            />
            <p className="docs-search-status" aria-live="polite">
              {error ||
                (!index
                  ? 'Loading search index...'
                  : query
                    ? `${hits.length} results`
                    : 'Full-text search. Use arrow keys and Enter, or Tab through links.')}
            </p>
            <ul id={`${id}-results`}>
              {hits.map((hit, i) => (
                <li key={hit.id}>
                  <a href={String(hit.url)} className={active === i ? 'selected' : ''}>
                    <span>{String(hit.section)}</span>
                    <strong>{String(hit.title)}</strong>
                    <small>{snippet(String(hit.text))}</small>
                  </a>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </>
  );
}
