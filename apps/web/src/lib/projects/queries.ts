'use client';

import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ProjectStatus } from '@pg-pilot/types';
import {
  projectsApi,
  type CreateProjectInput,
  type Project,
  type ProjectFilters,
} from '@/lib/api/endpoints';
import { isBusy, PROJECT_POLL_INTERVAL_MS } from './display';

export const projectKeys = {
  all: (orgSlug: string) => ['orgs', orgSlug, 'projects'] as const,
  list: (orgSlug: string, filters: ProjectFilters) =>
    ['orgs', orgSlug, 'projects', 'list', filters] as const,
  detail: (orgSlug: string, projectSlug: string) =>
    ['orgs', orgSlug, 'projects', 'detail', projectSlug] as const,
};

/** Projects of an organization, newest first, with "load more" pagination. */
export function useProjects(
  orgSlug: string,
  filters: ProjectFilters = {},
  limit = 24,
  enabled = true,
) {
  return useInfiniteQuery({
    enabled,
    queryKey: [...projectKeys.list(orgSlug, filters), limit],
    queryFn: ({ pageParam }) => projectsApi.list(orgSlug, { ...filters, cursor: pageParam, limit }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    // Keep refreshing while any listed project is provisioning or being deleted.
    refetchInterval: (query) =>
      query.state.data?.pages.some((page) => page.items.some((p) => isBusy(p.status)))
        ? PROJECT_POLL_INTERVAL_MS
        : false,
  });
}

/**
 * One project. Polls every few seconds while background work runs, or while `awaiting` names a
 * status the caller expects (after pause or resume); polling stops once it settles.
 */
export function useProject(
  orgSlug: string,
  projectSlug: string,
  awaiting: ProjectStatus | null = null,
) {
  return useQuery({
    queryKey: projectKeys.detail(orgSlug, projectSlug),
    queryFn: () => projectsApi.get(orgSlug, projectSlug),
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      if (!status) return false;
      return isBusy(status) || (awaiting !== null && status !== awaiting)
        ? PROJECT_POLL_INTERVAL_MS
        : false;
    },
  });
}

type LifecycleAction = 'pause' | 'resume' | 'retry';

/** Pause, resume or retry. The API answers 202; the status changes once the worker is done. */
export function useProjectAction(orgSlug: string, projectSlug: string, action: LifecycleAction) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => projectsApi[action](orgSlug, projectSlug),
    onSuccess: (project: Project) => {
      queryClient.setQueryData(projectKeys.detail(orgSlug, projectSlug), project);
      return queryClient.invalidateQueries({ queryKey: projectKeys.all(orgSlug) });
    },
  });
}

export function useCreateProject(orgSlug: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateProjectInput) => projectsApi.create(orgSlug, body),
    onSuccess: (project) => {
      queryClient.setQueryData(projectKeys.detail(orgSlug, project.slug), project);
      return queryClient.invalidateQueries({ queryKey: projectKeys.all(orgSlug) });
    },
  });
}

export function useRenameProject(orgSlug: string, projectSlug: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (name: string) => projectsApi.rename(orgSlug, projectSlug, name),
    onSuccess: (project) => {
      queryClient.setQueryData(projectKeys.detail(orgSlug, projectSlug), project);
      return queryClient.invalidateQueries({ queryKey: projectKeys.all(orgSlug) });
    },
  });
}

export function useDeleteProject(orgSlug: string, projectSlug: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { confirmName: string; keepFinalBackup?: boolean }) =>
      projectsApi.remove(orgSlug, projectSlug, input.confirmName, input.keepFinalBackup),
    onSuccess: () => {
      queryClient.removeQueries({ queryKey: projectKeys.detail(orgSlug, projectSlug) });
      return queryClient.invalidateQueries({ queryKey: projectKeys.all(orgSlug) });
    },
  });
}
