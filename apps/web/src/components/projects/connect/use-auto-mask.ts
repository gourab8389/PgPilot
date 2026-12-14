'use client';

import { useEffect } from 'react';

/** How long a revealed secret stays on screen before it is hidden again. */
export const REVEAL_SECONDS = 30;

/** Calls `hide` after REVEAL_SECONDS whenever `revealed` becomes true (and on unmount). */
export function useAutoMask(revealed: boolean, hide: () => void) {
  useEffect(() => {
    if (!revealed) return;
    const timer = setTimeout(hide, REVEAL_SECONDS * 1000);
    return () => clearTimeout(timer);
  }, [revealed, hide]);
}
