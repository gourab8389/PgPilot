'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { env } from '@/env';
import { backupsApi, deletedProjectsApi } from '@/lib/api/endpoints';
import { isActiveJob } from './format';

export const backupKeys = {
  all: (org: string, ref: string) => ['orgs', org, 'projects', ref, 'backups'] as const,
  list: (org: string, ref: string) => [...backupKeys.all(org, ref), 'list'] as const,
  exports: (org: string, ref: string) => [...backupKeys.all(org, ref), 'exports'] as const,
  schedule: (org: string, ref: string) => [...backupKeys.all(org, ref), 'schedule'] as const,
  restore: (org: string, ref: string, id: string) =>
    [...backupKeys.all(org, ref), 'restore', id] as const,
};

/** Polls every 2 seconds while any backup is queued or running. */
export function useBackups(org: string, ref: string, enabled: boolean) {
  return useQuery({
    queryKey: backupKeys.list(org, ref),
    queryFn: () => backupsApi.list(org, ref),
    enabled,
    refetchInterval: (query) =>
      query.state.data?.some((backup) => isActiveJob(backup.status)) ? 2000 : false,
  });
}

export function useExports(org: string, ref: string, enabled: boolean) {
  return useQuery({
    queryKey: backupKeys.exports(org, ref),
    queryFn: () => backupsApi.exports(org, ref),
    enabled,
    refetchInterval: (query) =>
      query.state.data?.some((row) => isActiveJob(row.status)) ? 2000 : 30_000,
  });
}

export function useSchedule(org: string, ref: string, enabled: boolean) {
  return useQuery({
    queryKey: backupKeys.schedule(org, ref),
    queryFn: () => backupsApi.schedule(org, ref),
    enabled,
  });
}

export function useBackupMutations(org: string, ref: string) {
  const client = useQueryClient();
  const refresh = () => client.invalidateQueries({ queryKey: backupKeys.all(org, ref) });
  return {
    create: useMutation({
      mutationFn: (body: Parameters<typeof backupsApi.create>[2]) =>
        backupsApi.create(org, ref, body),
      onSuccess: refresh,
    }),
    remove: useMutation({
      mutationFn: (id: string) => backupsApi.remove(org, ref, id),
      onSuccess: refresh,
    }),
    createExport: useMutation({
      mutationFn: (body: Parameters<typeof backupsApi.createExport>[2]) =>
        backupsApi.createExport(org, ref, body),
      onSuccess: refresh,
    }),
    saveSchedule: useMutation({
      mutationFn: (body: Parameters<typeof backupsApi.saveSchedule>[2]) =>
        backupsApi.saveSchedule(org, ref, body),
      onSuccess: (schedule) => client.setQueryData(backupKeys.schedule(org, ref), schedule),
    }),
    restore: useMutation({
      mutationFn: (input: { id: string } & Parameters<typeof backupsApi.restore>[3]) => {
        const { id, ...body } = input;
        return backupsApi.restore(org, ref, id, body);
      },
      // The new project appears in the projects list straight away.
      onSuccess: () => client.invalidateQueries({ queryKey: ['orgs', org, 'projects'] }),
    }),
  };
}

/** Progress of a restore, polled until it finishes. */
export function useRestoreJob(org: string, ref: string, id: string | null) {
  return useQuery({
    queryKey: backupKeys.restore(org, ref, id ?? 'none'),
    queryFn: () => backupsApi.restoreJob(org, ref, id!),
    enabled: id !== null,
    refetchInterval: (query) =>
      query.state.data && !isActiveJob(query.state.data.status) ? false : 2000,
  });
}

/** Asks for a short-lived link and lets the browser download it (no storage credentials). */
export async function downloadFrom(fetchLink: () => Promise<{ url: string }>): Promise<void> {
  const link = await fetchLink();
  // A full navigation to the API: the response is an attachment, so the page stays put.
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination
  window.location.assign(`${env.apiUrl}${link.url}`);
}

export const deletedKeys = { all: (org: string) => ['orgs', org, 'deleted-projects'] as const };

export function useDeletedProjects(org: string, enabled: boolean) {
  return useQuery({
    queryKey: deletedKeys.all(org),
    queryFn: () => deletedProjectsApi.list(org),
    enabled,
  });
}

export function useDeletedRestore(org: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { projectId: string } & Parameters<typeof deletedProjectsApi.restore>[2]) => {
      const { projectId, ...body } = input;
      return deletedProjectsApi.restore(org, projectId, body);
    },
    onSuccess: () => client.invalidateQueries({ queryKey: ['orgs', org, 'projects'] }),
  });
}

export function useDeletedRestoreJob(org: string, projectId: string, id: string | null) {
  return useQuery({
    queryKey: [...deletedKeys.all(org), 'restore', id ?? 'none'] as const,
    queryFn: () => deletedProjectsApi.restoreJob(org, projectId, id!),
    enabled: id !== null,
    refetchInterval: (query) =>
      query.state.data && !isActiveJob(query.state.data.status) ? false : 2000,
  });
}
