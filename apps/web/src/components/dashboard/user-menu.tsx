'use client';

import { toast } from 'sonner';
import { LogOut } from '@/components/icons';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { describeError } from '@/lib/api/describe-error';
import type { Me } from '@/lib/api/endpoints';
import { useLogout, useLogoutAll } from '@/lib/auth/session';

function initials(name: string): string {
  const parts = name.trim().split(/\s+/);
  return (
    (parts[0]?.[0] ?? '') + (parts.length > 1 ? (parts.at(-1)?.[0] ?? '') : '')
  ).toUpperCase();
}

export function UserMenu({ user }: { user: Me }) {
  const logout = useLogout();
  const logoutAll = useLogoutAll();

  // On success the hooks load /login as a fresh page; only failures need handling here.
  const signOut = async (everywhere: boolean) => {
    try {
      await (everywhere ? logoutAll : logout).mutateAsync();
    } catch (error) {
      toast.error(describeError(error));
    }
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className="rounded-full">
          <Avatar className="size-8">
            <AvatarFallback
              className="bg-accent text-primary text-xs font-medium"
              aria-hidden="true"
            >
              {initials(user.name)}
            </AvatarFallback>
          </Avatar>
          <span className="sr-only">Account menu for {user.name}</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuLabel className="flex flex-col gap-0.5 font-normal">
          <span className="truncate font-medium">{user.name}</span>
          <span className="text-muted-foreground truncate text-xs">{user.email}</span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => void signOut(false)}>
          <LogOut aria-hidden="true" />
          Log out
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void signOut(true)}>
          <LogOut aria-hidden="true" />
          Log out of all devices
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
