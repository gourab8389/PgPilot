'use client';

import { useState } from 'react';
import { IconPlugConnected } from '@/components/icons';
import { StatePanel } from '@/components/states/states';
import { useOrgAccess } from '@/lib/orgs/queries';
import { statusLabel } from '@/lib/projects/display';
import { useProject } from '@/lib/projects/queries';
import { ApiKeysCard } from './api-keys-card';
import { ConnectionCard } from './connection-card';
import { ResetPasswordCard } from './reset-password-card';

/** The Connect tab: connection strings, API keys and password reset. */
export function ProjectConnect({ orgSlug, projectSlug }: { orgSlug: string; projectSlug: string }) {
  const { can } = useOrgAccess(orgSlug);
  const { data: project } = useProject(orgSlug, projectSlug);
  const [passwordVersion, setPasswordVersion] = useState(0);
  if (!project) return null;

  if (!can('project.credentials.read')) {
    return (
      <StatePanel
        icon={<IconPlugConnected className="size-6" aria-hidden="true" />}
        title="Connection details are hidden for your role"
        description="Ask an owner, admin or developer of this organization for access."
      />
    );
  }
  if (project.status !== 'ACTIVE') {
    return (
      <StatePanel
        icon={<IconPlugConnected className="size-6" aria-hidden="true" />}
        title="Connection details are not available yet"
        description={`This project is ${statusLabel(project.status).toLowerCase()}. Connection strings appear here once it is active.`}
      />
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <ConnectionCard
        orgSlug={orgSlug}
        projectRef={project.ref}
        passwordVersion={passwordVersion}
      />
      <ApiKeysCard
        orgSlug={orgSlug}
        projectRef={project.ref}
        projectName={project.name}
        canRotate={can('project.credentials.rotate')}
      />
      {can('project.credentials.rotate') && (
        <ResetPasswordCard
          orgSlug={orgSlug}
          projectRef={project.ref}
          projectName={project.name}
          onReset={() => setPasswordVersion((version) => version + 1)}
        />
      )}
    </div>
  );
}
