'use client';
import { useState } from 'react';
export function CopyCode({ code }: { code: string }) {
  const [status, setStatus] = useState('Copy');
  return (
    <button
      type="button"
      className="docs-copy"
      aria-label="Copy code"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(code);
          setStatus('Copied');
          setTimeout(() => setStatus('Copy'), 1500);
        } catch {
          setStatus('Select code to copy');
        }
      }}
    >
      {status}
      <span className="sr-only" aria-live="polite">
        {status === 'Copied' ? 'Code copied' : ''}
      </span>
    </button>
  );
}
