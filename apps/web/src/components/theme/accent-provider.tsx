'use client';

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { ACCENT_STORAGE_KEY, accentCookie, resolveAccent, type Accent } from '@/lib/theme/accents';

interface AccentContextValue {
  accent: Accent;
  setAccent: (accent: Accent) => void;
}

const AccentContext = createContext<AccentContextValue | null>(null);

/** Writes the accent to <html data-accent>, localStorage and the cookie the server reads. */
function persistAccent(accent: Accent): void {
  document.documentElement.dataset.accent = accent;
  document.cookie = accentCookie(accent, window.location.protocol === 'https:');
  try {
    window.localStorage.setItem(ACCENT_STORAGE_KEY, accent);
  } catch {
    // Storage can be unavailable (private mode); the cookie still persists the choice.
  }
}

export function AccentProvider({
  initialAccent,
  children,
}: {
  initialAccent: Accent;
  children: ReactNode;
}) {
  // On the client, trust the attribute: the pre-paint script may have restored it from storage.
  const [accent, setAccentState] = useState<Accent>(() =>
    typeof document === 'undefined'
      ? initialAccent
      : resolveAccent(document.documentElement.dataset.accent),
  );

  const setAccent = useCallback((next: Accent) => {
    persistAccent(next);
    setAccentState(next);
  }, []);

  const value = useMemo(() => ({ accent, setAccent }), [accent, setAccent]);
  return <AccentContext.Provider value={value}>{children}</AccentContext.Provider>;
}

export function useAccent(): AccentContextValue {
  const context = useContext(AccentContext);
  if (!context) throw new Error('useAccent must be used inside <AccentProvider>');
  return context;
}
