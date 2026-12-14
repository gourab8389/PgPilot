'use client';
import { useState } from 'react';
import { useQuery, useMutation } from '@tanstack/react-query';
import {
  STORAGE_OPERATIONS,
  STORAGE_POLICY_RULES,
  type StoragePolicies,
  type StorageIdentity,
  type StorageOperation,
} from '@pg-pilot/types';
import { toast } from 'sonner';
import { apiRequest } from '@/lib/api/client';
import { describeError } from '@/lib/api/describe-error';
import { useOrgAccess } from '@/lib/orgs/queries';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
const explanation = {
  NONE: 'Deny access',
  OWNER_ONLY: 'Only the authenticated object owner',
  AUTHENTICATED: 'Any authenticated user with a sub',
  ANON: 'Anyone with a valid project key',
};
export function policyDenyHint(
  rule: string,
  role: StorageIdentity['role'],
  operation: string,
): string {
  if (rule === 'NONE')
    return `Change ${operation} from NONE to the least-permissive rule your app needs.`;
  if (rule === 'OWNER_ONLY')
    return role === 'authenticated'
      ? 'Use the stored owner’s sub; for ownerless files, upload to a new path with an authenticated JWT.'
      : 'Choose authenticated and use the stored owner’s sub.';
  return 'Choose authenticated and supply a nonempty sample sub.';
}
export function AccessPolicies({
  orgSlug,
  projectRef,
  bucket,
}: {
  orgSlug: string;
  projectRef: string;
  bucket: string;
}) {
  const { can } = useOrgAccess(orgSlug);
  const path = `/v1/orgs/${encodeURIComponent(orgSlug)}/projects/${projectRef}/storage/buckets/${bucket}/policies`;
  const query = useQuery({
    queryKey: ['storage-policies', orgSlug, projectRef, bucket],
    queryFn: () => apiRequest<StoragePolicies>(path),
    enabled: can('storage.policy.manage'),
  });
  const [draft, setDraft] = useState<StoragePolicies | null>(null);
  const [role, setRole] = useState<StorageIdentity['role']>('anon');
  const [sub, setSub] = useState('alice');
  const [operation, setOperation] = useState<StorageOperation>('READ');
  const [objectPath, setObjectPath] = useState('hello.txt');
  const save = useMutation({
    mutationFn: () =>
      apiRequest<StoragePolicies>(path, { method: 'PUT', body: draft ?? query.data }),
    onSuccess: async () => {
      await query.refetch();
      setDraft(null);
      toast.success('Access policies saved');
    },
    onError: (error) => toast.error(describeError(error)),
  });
  const test = useMutation({
    mutationFn: () =>
      apiRequest<{ allowed: boolean; reason: string }>(`${path}/test`, {
        method: 'POST',
        body: { role, ...(role === 'authenticated' ? { sub } : {}), operation, path: objectPath },
      }),
  });
  if (!can('storage.policy.manage')) return null;
  const rules = draft ?? query.data;
  return (
    <section
      aria-labelledby="access-policies-title"
      className="flex flex-col gap-4 rounded-lg border p-4"
    >
      <h3 id="access-policies-title" className="font-semibold">
        Access policies
      </h3>
      <p className="text-muted-foreground text-sm">
        Private buckets deny access by default. Service role bypasses policies. Public buckets allow
        anonymous reads. Owners are recorded from the JWT sub when a file is created.
      </p>
      <p className="text-muted-foreground text-sm">
        Existing objects uploaded through the dashboard or S3 have no owner unless owner metadata
        was set. OWNER_ONLY denies ownerless objects. Upload to a new path with an authenticated
        JWT, or ask an administrator to remove the old object before uploading again. Overwriting
        preserves its existing owner.
      </p>
      {query.isPending && <p role="status">Loading policies...</p>}
      {query.error && <p role="alert">{describeError(query.error)}</p>}
      {rules && (
        <>
          <div className="grid gap-3">
            {STORAGE_OPERATIONS.map((op) => (
              <div key={op} className="grid gap-1 sm:grid-cols-[5rem_1fr] sm:items-start">
                <Label htmlFor={`policy-${op}`} className="pt-2">
                  {op}
                </Label>
                <div>
                  <select
                    id={`policy-${op}`}
                    className="bg-background w-full rounded-md border p-2 text-sm"
                    value={rules[op]}
                    onChange={(e) => {
                      setDraft({ ...rules, [op]: e.target.value });
                      test.reset();
                    }}
                  >
                    {STORAGE_POLICY_RULES.map((rule) => (
                      <option key={rule} value={rule}>
                        {rule}
                      </option>
                    ))}
                  </select>
                  <p className="text-muted-foreground mt-1 text-xs">{explanation[rules[op]]}</p>
                </div>
              </div>
            ))}
          </div>
          {rules.WRITE === 'ANON' && (
            <p role="alert" className="text-sm font-medium">
              Anyone with a project key can upload or replace files. This can consume your storage
              quota.
            </p>
          )}
          <Button
            type="button"
            className="bg-primary text-primary-foreground hover:bg-primary/90"
            disabled={!draft || save.isPending}
            onClick={() => save.mutate()}
          >
            Save access policies
          </Button>
          <div className="flex flex-col gap-3 border-t pt-4">
            <h4 className="font-medium">Test as</h4>
            <p className="text-muted-foreground text-xs">
              Uses saved policies and the real stored owner. Save your changes before testing. LIST
              checks whether your identity can list its permitted files.
            </p>
            <Label htmlFor="test-policy-role">Role</Label>
            <select
              id="test-policy-role"
              className="bg-background rounded border p-2 text-sm"
              value={role}
              onChange={(e) => {
                setRole(e.target.value as StorageIdentity['role']);
                test.reset();
              }}
            >
              {['anon', 'authenticated', 'service_role'].map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
            {role === 'authenticated' && (
              <>
                <Label htmlFor="test-policy-sub">Sample sub</Label>
                <Input id="test-policy-sub" value={sub} onChange={(e) => setSub(e.target.value)} />
              </>
            )}
            <Label htmlFor="test-policy-operation">Operation</Label>
            <select
              id="test-policy-operation"
              className="bg-background rounded border p-2 text-sm"
              value={operation}
              onChange={(e) => {
                setOperation(e.target.value as StorageOperation);
                test.reset();
              }}
            >
              {STORAGE_OPERATIONS.map((op) => (
                <option key={op}>{op}</option>
              ))}
            </select>
            <Label htmlFor="test-policy-path">Object path</Label>
            <Input
              id="test-policy-path"
              value={objectPath}
              onChange={(e) => {
                setObjectPath(e.target.value);
                test.reset();
              }}
            />
            <Button
              type="button"
              variant="outline"
              disabled={test.isPending || !!draft}
              onClick={() => test.mutate()}
            >
              Test access
            </Button>
            {test.data && (
              <p role="status" className="text-sm">
                <strong>{test.data.allowed ? 'Allow' : 'Deny'}</strong>: {test.data.reason}
                {!test.data.allowed && (
                  <span className="mt-1 block text-muted-foreground">
                    {policyDenyHint(query.data?.[operation] ?? 'NONE', role, operation)}
                  </span>
                )}
              </p>
            )}
            {test.error && <p role="alert">{describeError(test.error)}</p>}
          </div>
        </>
      )}
    </section>
  );
}
