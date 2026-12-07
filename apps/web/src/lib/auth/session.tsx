'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useSyncExternalStore } from 'react';
import { setSessionExpiredHandler } from '@/lib/api/client';
import { authApi, invitationsApi, type Me, type Membership } from '@/lib/api/endpoints';
import { isApiError } from '@/lib/api/errors';
import { hasSessionHint, notifySessionHintChanged, subscribeSessionHint } from './session-hint';

export const queryKeys = {
  me: ['auth', 'me'] as const,
  orgs: ['orgs'] as const,
  org: (ref: string) => ['orgs', ref] as const,
};

/** Whether the spx_s hint cookie says a session probably exists (false during SSR). */
export function useSessionHint(): boolean {
  return useSyncExternalStore(
    subscribeSessionHint,
    () => hasSessionHint(),
    () => false,
  );
}

export interface Session {
  user: Me | null;
  memberships: Membership[];
  isLoading: boolean;
  isAuthenticated: boolean;
  isVerified: boolean;
}

/** The signed-in user from GET /v1/auth/me. Skips the request entirely without a session hint. */
export function useSession(): Session {
  const hint = useSessionHint();
  const query = useQuery({
    queryKey: queryKeys.me,
    enabled: hint,
    queryFn: async () => {
      try {
        return await authApi.me({ onUnauthenticated: 'throw' });
      } catch (error) {
        if (isApiError(error, 401)) {
          notifySessionHintChanged(); // the failed refresh cleared the cookies
          return null;
        }
        throw error;
      }
    },
  });
  const user = hint ? (query.data ?? null) : null;
  return {
    user,
    memberships: user?.memberships ?? [],
    isLoading: hint && query.isPending,
    isAuthenticated: user !== null,
    isVerified: user?.emailVerified ?? false,
  };
}

/** Registers how an unrecoverable 401 is handled: drop cached data, then go to login. */
export function SessionExpiryHandler(): null {
  const queryClient = useQueryClient();
  useEffect(() => {
    setSessionExpiredHandler(() => {
      queryClient.clear();
      notifySessionHintChanged();
      const returnTo = `${window.location.pathname}${window.location.search}`;
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- full reload drops all client state on purpose
      window.location.assign(`/login?returnTo=${encodeURIComponent(returnTo)}`);
    });
  }, [queryClient]);
  return null;
}

/** After the session cookies change: re-read the hint and reload the user. */
function useSessionChanged() {
  const queryClient = useQueryClient();
  return async () => {
    notifySessionHintChanged();
    await queryClient.invalidateQueries({ queryKey: queryKeys.me });
  };
}

/**
 * After signing out: load /login as a fresh page. A full navigation (rather than clearing the
 * cache in place) means nothing from the previous user survives, and the dashboard never sees an
 * intermediate "no user" state that it would treat as an expired session.
 */
function goToLoginAfterSignOut(): void {
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- full reload drops all client state on purpose
  window.location.assign('/login');
}

export function useLogin() {
  const changed = useSessionChanged();
  return useMutation({ mutationFn: authApi.login, onSuccess: changed });
}

export function useSignup() {
  const changed = useSessionChanged();
  return useMutation({ mutationFn: authApi.signup, onSuccess: changed });
}

export function useLogout() {
  return useMutation({ mutationFn: authApi.logout, onSuccess: goToLoginAfterSignOut });
}

export function useLogoutAll() {
  return useMutation({ mutationFn: authApi.logoutAll, onSuccess: goToLoginAfterSignOut });
}

export function useResendVerification() {
  return useMutation({ mutationFn: authApi.resendVerification });
}

export function useForgotPassword() {
  return useMutation({ mutationFn: authApi.forgotPassword });
}

export function useResetPassword() {
  return useMutation({ mutationFn: authApi.resetPassword });
}

export function useVerifyEmail() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: authApi.verifyEmail,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.me }),
  });
}

export function useAcceptInvitation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: invitationsApi.accept,
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.me });
      await queryClient.invalidateQueries({ queryKey: queryKeys.orgs });
    },
  });
}
