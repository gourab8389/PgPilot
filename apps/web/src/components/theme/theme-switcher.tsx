'use client';

import { useTheme } from 'next-themes';
import { DropdownMenu as DropdownMenuPrimitive } from 'radix-ui';
import { cn } from 'cn';
import { Check, Monitor, Moon, Sun } from '@/components/icons';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { ACCENT_LABELS, ACCENT_SWATCHES, ACCENTS, isAccent } from '@/lib/theme/accents';
import { useAccent } from './accent-provider';

const MODES = [
  { value: 'light', label: 'Light', icon: Sun },
  { value: 'dark', label: 'Dark', icon: Moon },
  { value: 'system', label: 'System', icon: Monitor },
] as const;

/**
 * Mode (light / dark / system) and accent picker. A Radix menu, so it is fully keyboard
 * accessible: arrow keys move between options, Enter/Space selects, Escape closes.
 */
export function ThemeSwitcher({ align = 'end' }: { align?: 'start' | 'end' }) {
  const { theme, setTheme } = useTheme();
  const { accent, setAccent } = useAccent();

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" aria-label="Theme settings">
          <Sun className="dark:hidden" aria-hidden="true" />
          <Moon className="hidden dark:block" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align={align} className="w-60">
        <DropdownMenuLabel>Mode</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={theme ?? 'system'} onValueChange={setTheme}>
          {MODES.map(({ value, label, icon: Icon }) => (
            <DropdownMenuRadioItem key={value} value={value}>
              <Icon aria-hidden="true" />
              {label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>Accent color</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={accent}
          onValueChange={(value) => isAccent(value) && setAccent(value)}
          className="flex flex-wrap gap-2 px-2 pt-1 pb-2"
        >
          {ACCENTS.map((option) => (
            <DropdownMenuPrimitive.RadioItem
              key={option}
              value={option}
              aria-label={ACCENT_LABELS[option]}
              title={ACCENT_LABELS[option]}
              // Keep the menu open so accents can be compared quickly.
              onSelect={(event) => event.preventDefault()}
              className={cn(
                'relative flex size-7 cursor-pointer items-center justify-center rounded-full outline-none',
                'ring-offset-2 ring-offset-popover transition-shadow',
                'focus-visible:ring-2 focus-visible:ring-ring data-[highlighted]:ring-2 data-[highlighted]:ring-ring',
              )}
              style={{ backgroundColor: ACCENT_SWATCHES[option] }}
            >
              <DropdownMenuPrimitive.ItemIndicator>
                <Check className="size-4 text-white" aria-hidden="true" />
              </DropdownMenuPrimitive.ItemIndicator>
            </DropdownMenuPrimitive.RadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
