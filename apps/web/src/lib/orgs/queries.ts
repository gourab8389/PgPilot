'use client';

import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type InfiniteData,
} from '@tanstack/react-query';
import { roleHasPermission, type AuditAction, type OrgRole, type Permission } from '@pg-pilot/types';
import {
  auditApi,
  membersApi,
  orgInvitationsApi,
  orgsApi,
  type CursorPage,
  type Member,
  type OrgInvitation,
} from '@/lib/api/endpoints';
import { queryKeys } from '@/lib/auth/session';

export const orgKeys = {
  members: (slug: string) => ['orgs', slug, 'members'] as const,
  invitations: (slug: string) => ['orgs', slug, 'invitations'] as const,
  audit: (slug: string, filters: AuditFilters) => ['orgs', slug, 'audit', filters] as const,
};

export interface AuditFilters {
  action?: AuditAction;
  actorUserId?: string;
}

/** Organizations the signed-in user belongs to (GET /v1/orgs). */
export function useOrgs() {
  return useQuery({ queryKey: queryKeys.orgs, queryFn: orgsApi.list });
}

/** One organization with the caller's role, permissions and member count. */
export function useOrg(slug: string) {
  return useQuery({ queryKey: queryKeys.org(slug), queryFn: () => orgsApi.get(slug) });
}

/**
 * The caller's access in an organization. `can()` uses the permissions the API returned for the
 * caller, so the UI hides exactly what the API would refuse.
 */
export function useOrgAccess(slug: string) {
  const org = useOrg(slug);
  const role: OrgRole | undefined = org.data?.role;
  const can = (permission: Permission) =>
    org.data
      ? org.data.permissions.includes(permission)
      : !!role && roleHasPermission(role, permission);
  return { org: org.data, role, can, isLoading: org.isPending, error: org.error };
}

export function useMembers(slug: string, enabled = true) {
  return useInfiniteQuery({
    queryKey: orgKeys.members(slug),
    queryFn: ({ pageParam }) => membersApi.list(slug, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled,
  });
}

export function useInvitations(slug: string, enabled = true) {
  return useQuery({
    queryKey: orgKeys.invitations(slug),
    queryFn: () => orgInvitationsApi.list(slug),
    enabled,
  });
}

export function useAuditLogs(slug: string, filters: AuditFilters, enabled = true) {
  return useInfiniteQuery({
    queryKey: orgKeys.audit(slug, filters),
    queryFn: ({ pageParam }) => auditApi.list(slug, { ...filters, cursor: pageParam }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled,
  });
}

/** Refetches everything that depends on an organization's membership or settings. */
function useInvalidateOrg() {
  const queryClient = useQueryClient();
  return async (slug?: string) => {
    await queryClient.invalidateQueries({ queryKey: queryKeys.orgs });
    await queryClient.invalidateQueries({ queryKey: queryKeys.me });
    if (slug) await queryClient.invalidateQueries({ queryKey: ['orgs', slug] });
  };
}

export function useCreateOrg() {
  const invalidate = useInvalidateOrg();
  return useMutation({ mutationFn: orgsApi.create, onSuccess: () => invalidate() });
}

export function useUpdateOrg(slug: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: { name?: string; slug?: string }) => orgsApi.update(slug, body),
    onSuccess: async (updated) => {
      queryClient.setQueryData(queryKeys.org(updated.slug), updated);
      await queryClient.invalidateQueries({ queryKey: queryKeys.orgs });
      await queryClient.invalidateQueries({ queryKey: queryKeys.me });
    },
  });
}

export function useDeleteOrg(slug: string) {
  const invalidate = useInvalidateOrg();
  return useMutation({
    mutationFn: (confirmName: string) => orgsApi.remove(slug, confirmName),
    onSuccess: () => invalidate(),
  });
}

export function useTransferOwnership(slug: string) {
  const invalidate = useInvalidateOrg();
  return useMutation({
    mutationFn: (newOwnerUserId: string) => orgsApi.transferOwnership(slug, newOwnerUserId),
    onSuccess: () => invalidate(slug),
  });
}

export function useLeaveOrg(slug: string) {
  const invalidate = useInvalidateOrg();
  return useMutation({ mutationFn: () => orgsApi.leave(slug), onSuccess: () => invalidate() });
}

type MembersCache = InfiniteData<CursorPage<Member>, string | undefined>;

/** Role change with an optimistic update of the members list, rolled back on error. */
export function useChangeRole(slug: string) {
  const queryClient = useQueryClient();
  const key = orgKeys.members(slug);
  return useMutation({
    mutationFn: ({ userId, role }: { userId: string; role: OrgRole }) =>
      membersApi.changeRole(slug, userId, role),
    onMutate: async ({ userId, role }) => {
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<MembersCache>(key);
      queryClient.setQueryData<MembersCache>(
        key,
        (data) =>
          data && {
            ...data,
            pages: data.pages.map((page) => ({
              ...page,
              items: page.items.map((m) => (m.userId === userId ? { ...m, role } : m)),
            })),
          },
      );
      return { previous };
    },
    onError: (_error, _vars, context) => queryClient.setQueryData(key, context?.previous),
    onSettled: async () => {
      await queryClient.invalidateQueries({ queryKey: key });
      await queryClient.invalidateQueries({ queryKey: queryKeys.org(slug) });
    },
  });
}

export function useRemoveMember(slug: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (userId: string) => membersApi.remove(slug, userId),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: orgKeys.members(slug) });
      await queryClient.invalidateQueries({ queryKey: queryKeys.org(slug) });
    },
  });
}

export function useInvite(slug: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: { email: string; role: OrgRole }) => orgInvitationsApi.create(slug, body),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: orgKeys.invitations(slug) }),
  });
}

/** Revoke with an optimistic removal from the pending list, rolled back on error. */
export function useRevokeInvitation(slug: string) {
  const queryClient = useQueryClient();
  const key = orgKeys.invitations(slug);
  return useMutation({
    mutationFn: (id: string) => orgInvitationsApi.revoke(slug, id),
    onMutate: async (id) => {
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<OrgInvitation[]>(key);
      queryClient.setQueryData<OrgInvitation[]>(key, (list) => list?.filter((i) => i.id !== id));
      return { previous };
    },
    onError: (_error, _id, context) => queryClient.setQueryData(key, context?.previous),
    onSettled: () => queryClient.invalidateQueries({ queryKey: key }),
  });
}

export function useResendInvitation(slug: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => orgInvitationsApi.resend(slug, id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: orgKeys.invitations(slug) }),
  });
}
