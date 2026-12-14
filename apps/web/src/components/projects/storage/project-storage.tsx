'use client';

import { IconBucket } from '@/components/icons';
import { StatePanel } from '@/components/states/states';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useOrgAccess } from '@/lib/orgs/queries';
import { statusLabel } from '@/lib/projects/display';
import { useProject } from '@/lib/projects/queries';
import { BucketsTab } from './buckets-tab';
import { KeysTab } from './keys-tab';
import { SnippetsTab } from './snippets-tab';

/** The Storage tab of a project: buckets, access keys and code snippets. */
export function ProjectStorage({ orgSlug, projectSlug }: { orgSlug: string; projectSlug: string }) {
  const { can, isLoading } = useOrgAccess(orgSlug);
  const { data: project } = useProject(orgSlug, projectSlug);
  if (isLoading || !project) return <Skeleton className="h-64 w-full" />;

  if (!can('storage.read')) {
    return (
      <StatePanel
        icon={<IconBucket className="size-6" aria-hidden="true" />}
        title="Storage is hidden for your role"
        description="Ask an owner or admin of this organization for access."
      />
    );
  }
  if (project.status !== 'ACTIVE') {
    return (
      <StatePanel
        icon={<IconBucket className="size-6" aria-hidden="true" />}
        title="Storage is not available yet"
        description={`This project is ${statusLabel(project.status).toLowerCase()}. Storage appears here once it is active.`}
      />
    );
  }

  const keys = can('storage.keys.manage');
  return (
    <Tabs defaultValue="buckets" className="gap-6">
      <TabsList aria-label="Storage sections">
        <TabsTrigger value="buckets">Buckets</TabsTrigger>
        {keys && <TabsTrigger value="keys">Access keys</TabsTrigger>}
        <TabsTrigger value="snippets">Code snippets</TabsTrigger>
      </TabsList>
      <TabsContent value="buckets">
        <BucketsTab
          orgSlug={orgSlug}
          projectSlug={projectSlug}
          projectRef={project.ref}
          can={{ write: can('storage.write'), delete: can('storage.delete'), keys }}
        />
      </TabsContent>
      {keys && (
        <TabsContent value="keys">
          <KeysTab orgSlug={orgSlug} projectRef={project.ref} />
        </TabsContent>
      )}
      <TabsContent value="snippets">
        <SnippetsTab orgSlug={orgSlug} projectRef={project.ref} />
      </TabsContent>
    </Tabs>
  );
}
