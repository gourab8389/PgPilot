import Image from 'next/image';
import Link from 'next/link';
import { cn } from 'cn';

/** PG Pilot brand mark. Links home unless `href` is null. */
export function Logo({
  href = '/',
  className,
  showText = true,
}: {
  href?: string | null;
  className?: string;
  showText?: boolean;
}) {
  const mark = (
    <span className={cn('inline-flex items-center gap-2 font-semibold tracking-tight', className)}>
      <Image
        src="/pg-pilot.svg"
        alt={!showText && href === null ? 'PG Pilot' : ''}
        width={32}
        height={32}
        className="shadow-card size-8 shrink-0 rounded-lg"
        unoptimized
      />
      {showText && <span className="text-lg">PG Pilot</span>}
    </span>
  );
  if (href === null) return mark;
  return (
    <Link href={href} aria-label="PG Pilot home" className="rounded-lg">
      {mark}
    </Link>
  );
}
