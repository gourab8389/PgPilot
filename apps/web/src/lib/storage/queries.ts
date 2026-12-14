'use client';

import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { storageApi, type BucketInput } from '@/lib/api/endpoints';

export const storageKeys = {
  all: (org: string, project: string) => ['orgs', org, 'projects', project, 'storage'] as const,
  buckets: (org: string, project: string) => [...storageKeys.all(org, project), 'buckets'] as const,
  bucket: (org: string, project: string, bucket: string) =>
    [...storageKeys.all(org, project), 'bucket', bucket] as const,
  usage: (org: string, project: string) => [...storageKeys.all(org, project), 'usage'] as const,
  keys: (org: string, project: string) => [...storageKeys.all(org, project), 'keys'] as const,
  files: (org: string, project: string, bucket: string, prefix: string) =>
    [...storageKeys.all(org, project), 'files', bucket, prefix] as const,
  overview: (org: string) => ['orgs', org, 'storage', 'overview'] as const,
};

export function useBuckets(org: string, project: string, enabled = true) {
  return useQuery({
    queryKey: storageKeys.buckets(org, project),
    queryFn: () => storageApi.buckets(org, project),
    enabled,
  });
}

export function useBucket(org: string, project: string, bucket: string, enabled = true) {
  return useQuery({
    queryKey: storageKeys.bucket(org, project, bucket),
    queryFn: () => storageApi.bucket(org, project, bucket),
    enabled,
    retry: false,
  });
}

export function useStorageUsage(org: string, project: string, enabled = true) {
  return useQuery({
    queryKey: storageKeys.usage(org, project),
    queryFn: () => storageApi.usage(org, project),
    enabled,
  });
}

export function useOrgStorageOverview(org: string, enabled = true) {
  return useQuery({
    queryKey: storageKeys.overview(org),
    queryFn: () => storageApi.overview(org),
    enabled,
  });
}

export function useStorageKeys(org: string, project: string, enabled = true) {
  return useQuery({
    queryKey: storageKeys.keys(org, project),
    queryFn: () => storageApi.keys(org, project),
    enabled,
  });
}

/** Folders and files under one prefix, loaded page by page. */
export function useFiles(org: string, project: string, bucket: string, prefix: string) {
  return useInfiniteQuery({
    queryKey: storageKeys.files(org, project, bucket, prefix),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      storageApi.list(org, project, bucket, { prefix, cursor: pageParam, limit: 100 }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
}

export function useBucketMutations(org: string, project: string) {
  const client = useQueryClient();
  const refresh = () => {
    void client.invalidateQueries({ queryKey: storageKeys.buckets(org, project) });
    void client.invalidateQueries({ queryKey: storageKeys.usage(org, project) });
    void client.invalidateQueries({ queryKey: storageKeys.overview(org) });
  };
  return {
    create: useMutation({
      mutationFn: (body: BucketInput) => storageApi.createBucket(org, project, body),
      onSuccess: refresh,
    }),
    update: useMutation({
      mutationFn: (input: { bucket: string; body: Parameters<typeof storageApi.updateBucket>[3] }) =>
        storageApi.updateBucket(org, project, input.bucket, input.body),
      onSuccess: (updated) => {
        client.setQueryData(storageKeys.bucket(org, project, updated.id), updated);
        client.setQueryData(storageKeys.bucket(org, project, updated.name), updated);
        refresh();
      },
    }),
    remove: useMutation({
      mutationFn: (input: { bucket: string; confirmName: string; force: boolean }) =>
        storageApi.deleteBucket(org, project, input.bucket, {
          confirmName: input.confirmName,
          force: input.force,
        }),
      onSuccess: refresh,
    }),
  };
}

export function useKeyMutations(org: string, project: string) {
  const client = useQueryClient();
  const refresh = () => client.invalidateQueries({ queryKey: storageKeys.keys(org, project) });
  return {
    create: useMutation({
      mutationFn: (body: Parameters<typeof storageApi.createKey>[2]) =>
        storageApi.createKey(org, project, body),
      onSuccess: refresh,
    }),
    revoke: useMutation({
      mutationFn: (id: string) => storageApi.revokeKey(org, project, id),
      onSuccess: refresh,
    }),
  };
}

export function useFileMutations(org: string, project: string, bucket: string) {
  const client = useQueryClient();
  const refresh = () => {
    void client.invalidateQueries({ queryKey: [...storageKeys.all(org, project), 'files', bucket] });
    void client.invalidateQueries({ queryKey: storageKeys.usage(org, project) });
    void client.invalidateQueries({ queryKey: storageKeys.buckets(org, project) });
  };
  return {
    remove: useMutation({
      mutationFn: (path: string) => storageApi.deleteObject(org, project, bucket, path),
      onSuccess: refresh,
    }),
    folder: useMutation({
      mutationFn: (path: string) => storageApi.createFolder(org, project, bucket, path),
      onSuccess: refresh,
    }),
    move: useMutation({
      mutationFn: (body: { from: string; to: string }) =>
        storageApi.move(org, project, bucket, body),
      onSuccess: refresh,
    }),
    refresh,
  };
}
