'use client';
import { Children, useId, useRef, useState, type ReactNode } from 'react';
export function DocTabs({
  labels,
  items,
  children,
}: {
  labels?: string[];
  items?: string[];
  children: ReactNode;
}) {
  const values = labels ?? items ?? [];
  const tabs = Children.toArray(children).filter((child) => typeof child !== 'string');
  const [active, setActive] = useState(0);
  const id = useId();
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  return (
    <div className="docs-tabs">
      <div className="docs-tab-scroll">
        <div role="tablist" aria-label="Code languages">
          {values.map((label, i) => (
            <button
              key={label}
              ref={(el) => {
                refs.current[i] = el;
              }}
              type="button"
              role="tab"
              id={`${id}-tab-${i}`}
              aria-controls={`${id}-panel-${i}`}
              aria-selected={active === i}
              tabIndex={active === i ? 0 : -1}
              onClick={() => setActive(i)}
              onKeyDown={(e) => {
                let next = i;
                if (e.key === 'ArrowRight') next = (i + 1) % values.length;
                else if (e.key === 'ArrowLeft') next = (i - 1 + values.length) % values.length;
                else if (e.key === 'Home') next = 0;
                else if (e.key === 'End') next = values.length - 1;
                else return;
                e.preventDefault();
                setActive(next);
                refs.current[next]?.focus();
              }}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      {tabs.map((tab, i) => (
        <div
          key={i}
          role="tabpanel"
          id={`${id}-panel-${i}`}
          aria-labelledby={`${id}-tab-${i}`}
          hidden={active !== i}
        >
          {tab}
        </div>
      ))}
    </div>
  );
}
