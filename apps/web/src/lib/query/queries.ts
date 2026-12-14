'use client';

import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { queryApi, type TableDataParams } from '@/lib/api/endpoints';

export const queryKeys = {
  all: (org: string, ref: string) => ['orgs', org, 'projects', ref, 'query'] as const,
  schema: (org: string, ref: string, showSystem: boolean) =>
    [...queryKeys.all(org, ref), 'schema', showSystem] as const,
  table: (org: string, ref: string, schema: string, table: string) =>
    [...queryKeys.all(org, ref), 'table', schema, table] as const,
  tableData: (org: string, ref: string, schema: string, table: string, p: TableDataParams) =>
    [...queryKeys.all(org, ref), 'table-data', schema, table, p] as const,
  history: (org: string, ref: string) => [...queryKeys.all(org, ref), 'history'] as const,
  saved: (org: string, ref: string) => [...queryKeys.all(org, ref), 'saved'] as const,
};

/** The schema cache: feeds the browser tree and the editor's autocomplete. */
export function useSchema(org: string, ref: string, showSystem: boolean, enabled = true) {
  return useQuery({
    queryKey: queryKeys.schema(org, ref, showSystem),
    queryFn: () => queryApi.schema(org, ref, showSystem),
    enabled,
    staleTime: 60_000,
  });
}

export function useTableInfo(org: string, ref: string, schema: string, table: string) {
  return useQuery({
    queryKey: queryKeys.table(org, ref, schema, table),
    queryFn: () => queryApi.table(org, ref, schema, table),
    staleTime: 30_000,
  });
}

export function useTableData(
  org: string,
  ref: string,
  schema: string,
  table: string,
  params: TableDataParams,
) {
  return useQuery({
    queryKey: queryKeys.tableData(org, ref, schema, table, params),
    queryFn: () => queryApi.tableData(org, ref, schema, table, params),
    placeholderData: keepPreviousData,
    retry: false,
  });
}

export function useHistory(org: string, ref: string, enabled = true) {
  return useInfiniteQuery({
    queryKey: queryKeys.history(org, ref),
    queryFn: ({ pageParam }) => queryApi.history(org, ref, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled,
  });
}

export function useDeleteHistory(org: string, ref: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => queryApi.deleteHistory(org, ref, id),
    onSuccess: () => client.invalidateQueries({ queryKey: queryKeys.history(org, ref) }),
  });
}

export function useClearHistory(org: string, ref: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => queryApi.clearHistory(org, ref),
    onSuccess: () => client.invalidateQueries({ queryKey: queryKeys.history(org, ref) }),
  });
}

export function useSavedQueries(org: string, ref: string, enabled = true) {
  return useQuery({
    queryKey: queryKeys.saved(org, ref),
    queryFn: () => queryApi.savedQueries(org, ref),
    enabled,
  });
}

export function useSavedQueryMutations(org: string, ref: string) {
  const client = useQueryClient();
  const refresh = () => client.invalidateQueries({ queryKey: queryKeys.saved(org, ref) });
  return {
    create: useMutation({
      mutationFn: (body: { name: string; sqlText: string; shared?: boolean }) =>
        queryApi.createSaved(org, ref, body),
      onSuccess: refresh,
    }),
    update: useMutation({
      mutationFn: ({
        id,
        ...body
      }: {
        id: string;
        name?: string;
        sqlText?: string;
        shared?: boolean;
      }) => queryApi.updateSaved(org, ref, id, body),
      onSuccess: refresh,
    }),
    remove: useMutation({
      mutationFn: (id: string) => queryApi.deleteSaved(org, ref, id),
      onSuccess: refresh,
    }),
  };
}
