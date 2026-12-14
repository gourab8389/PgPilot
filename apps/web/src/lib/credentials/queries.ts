'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { credentialsApi } from '@/lib/api/endpoints';

export const credentialKeys = {
  connection: (org: string, ref: string) => ['orgs', org, 'projects', ref, 'connection'] as const,
  apiKeys: (org: string, ref: string) => ['orgs', org, 'projects', ref, 'api-keys'] as const,
};

/** Masked connection details. Revealed secrets are never cached: see useReveal* below. */
export function useConnection(org: string, ref: string, enabled: boolean) {
  return useQuery({
    queryKey: credentialKeys.connection(org, ref),
    queryFn: () => credentialsApi.connection(org, ref),
    enabled,
  });
}

export function useApiKeys(org: string, ref: string, enabled: boolean) {
  return useQuery({
    queryKey: credentialKeys.apiKeys(org, ref),
    queryFn: () => credentialsApi.apiKeys(org, ref),
    enabled,
  });
}

/** gcTime 0: a revealed secret disappears from memory as soon as nothing displays it. */
export function useRevealConnection(org: string, ref: string) {
  return useMutation({
    mutationFn: () => credentialsApi.revealConnection(org, ref),
    gcTime: 0,
  });
}

export function useRevealApiKeys(org: string, ref: string) {
  return useMutation({ mutationFn: () => credentialsApi.revealApiKeys(org, ref), gcTime: 0 });
}

export function useRotatePassword(org: string, ref: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (confirmName: string) => credentialsApi.rotatePassword(org, ref, confirmName),
    onSuccess: (info) => queryClient.setQueryData(credentialKeys.connection(org, ref), info),
  });
}

export function useRotateApiKeys(org: string, ref: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (confirmName: string) => credentialsApi.rotateApiKeys(org, ref, confirmName),
    onSuccess: (keys) => queryClient.setQueryData(credentialKeys.apiKeys(org, ref), keys),
  });
}
