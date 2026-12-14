import { ProjectShell } from '@/components/projects/project-shell';

export default async function ProjectLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ orgSlug: string; projectSlug: string }>;
}) {
  const { orgSlug, projectSlug } = await params;
  return (
    <ProjectShell orgSlug={orgSlug} projectSlug={projectSlug}>
      {children}
    </ProjectShell>
  );
}
