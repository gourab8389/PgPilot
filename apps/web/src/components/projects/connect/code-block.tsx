'use client';

import { cn } from 'cn';
import { useState } from 'react';
import { toast } from 'sonner';
import { Check, Copy } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { tokenize, type TokenKind } from '@/lib/credentials/highlight';

/** AA-contrast colors on the muted background in light and dark mode. */
const TOKEN_CLASSES: Record<TokenKind, string> = {
  comment: 'text-slate-600 italic dark:text-slate-400',
  string: 'text-emerald-800 dark:text-emerald-300',
  keyword: 'text-violet-800 dark:text-violet-300',
  placeholder: 'rounded bg-amber-200 px-0.5 text-amber-950 dark:bg-amber-900 dark:text-amber-100',
  plain: 'text-foreground',
};

/** Syntax-highlighted code in JetBrains Mono with a copy button. */
export function CodeBlock({
  code,
  label,
  className,
}: {
  code: string;
  /** Accessible name for the block and its copy button, e.g. "Connection string". */
  label: string;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      toast.success(`${label} copied`);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error('Could not copy. Select the text and copy it manually.');
    }
  };

  return (
    <div className={cn('bg-muted flex items-start gap-1 rounded-lg border p-1', className)}>
      {/* tabIndex: keyboard users can scroll long, non-wrapping lines. */}
      <pre
        tabIndex={0}
        aria-label={label}
        className="focus-visible:ring-ring/50 overflow-x-auto min-w-0 flex-1 rounded-md p-3 font-mono text-xs leading-relaxed outline-none focus-visible:ring-[3px]"
      >
        <code>
          {tokenize(code).map((token, index) => (
            <span key={index} className={TOKEN_CLASSES[token.kind]}>
              {token.text}
            </span>
          ))}
        </code>
      </pre>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="shrink-0"
        aria-label={`Copy ${label.toLowerCase()}`}
        onClick={copy}
      >
        {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
      </Button>
    </div>
  );
}
