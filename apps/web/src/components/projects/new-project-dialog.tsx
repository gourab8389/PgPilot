'use client';
import { projectQuota, QUOTA, PROJECT_TIER_RESOURCES } from '@pg-pilot/types';

import {
  DEFAULT_POSTGRES_VERSION,
  POSTGRES_VERSIONS,
  PROJECT_ENVIRONMENTS,
  PROJECT_TIERS,
  type PostgresVersion,
  type ProjectEnvironment,
  type ProjectTier,
} from '@pg-pilot/types';
import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import { toast } from 'sonner';
import { FormError } from '@/components/auth/auth-card';
import { Check, IconWorld } from '@/components/icons';
import { VerifyEmailNotice } from '@/components/org/verify-email-notice';
import { Spinner } from '@/components/states/states';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { describeError, isVerificationRequired } from '@/lib/api/describe-error';
import {
  PROJECT_ENVIRONMENT_LABELS,
  PROJECT_TIER_DETAILS,
  regionLabel,
} from '@/lib/projects/display';
import { useCreateProject } from '@/lib/projects/queries';
import { projectHref } from './project-card';

const STEPS = ['Basics', 'Configuration', 'Review'] as const;

const ENVIRONMENT_HINTS: Record<ProjectEnvironment, string> = {
  DEVELOPMENT: 'For building and testing. Safe to experiment.',
  PRODUCTION: 'For live traffic. Changes are more carefully guarded.',
};

const TIER_FEATURES = Object.fromEntries(
  PROJECT_TIERS.map((t) => {
    const q = projectQuota(t);
    return [
      t,
      [
        `${PROJECT_TIER_RESOURCES[t].memoryLimitMb} MB RAM${t === 'STARTER' ? ' (nominal shared allocation)' : ''}`,
        `Database: ${q.databaseBaseBytes / QUOTA.gib} GiB base + 0 GiB extra`,
        `Files: ${q.fileBaseBytes / QUOTA.gib} GiB base + 0 GiB extra`,
      ],
    ];
  }),
) as Record<ProjectTier, string[]>;

function ChoiceCard({
  value,
  title,
  description,
  features,
}: {
  value: string;
  title: string;
  description: string;
  features?: string[];
}) {
  const id = useId();
  return (
    <Label
      htmlFor={id}
      className="has-[[data-state=checked]]:border-primary has-[[data-state=checked]]:bg-accent flex cursor-pointer items-start gap-3 rounded-lg border p-4 font-normal"
    >
      <RadioGroupItem id={id} value={value} className="mt-0.5" />
      <span className="flex flex-col gap-1">
        <span className="font-medium">{title}</span>
        <span className="text-muted-foreground text-sm">{description}</span>
        {features && (
          <ul className="mt-1 flex flex-col gap-1 text-sm">
            {features.map((feature) => (
              <li key={feature} className="flex items-center gap-1.5">
                <Check className="text-primary size-3.5" aria-hidden="true" />
                {feature}
              </li>
            ))}
          </ul>
        )}
      </span>
    </Label>
  );
}

export function NewProjectDialog({
  orgSlug,
  isVerified,
  open,
  onOpenChange,
}: {
  orgSlug: string;
  isVerified: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const router = useRouter();
  const create = useCreateProject(orgSlug);
  const nameId = useId();
  const [step, setStep] = useState(0);
  const [name, setName] = useState('');
  const [nameError, setNameError] = useState<string | null>(null);
  const [environment, setEnvironment] = useState<ProjectEnvironment>('DEVELOPMENT');
  const [tier, setTier] = useState<ProjectTier>('STARTER');
  const [postgresVersion, setPostgresVersion] = useState<PostgresVersion>(DEFAULT_POSTGRES_VERSION);

  const reset = () => {
    setStep(0);
    setName('');
    setNameError(null);
    setEnvironment('DEVELOPMENT');
    setTier('STARTER');
    setPostgresVersion(DEFAULT_POSTGRES_VERSION);
    create.reset();
  };

  const next = () => {
    if (step === 0) {
      const trimmed = name.trim();
      if (!trimmed) return setNameError('Enter a project name');
      if (trimmed.length > 64) return setNameError('Use at most 64 characters');
      setNameError(null);
    }
    setStep((s) => Math.min(s + 1, STEPS.length - 1));
  };

  const onCreate = async () => {
    if (create.isPending) return;
    try {
      const project = await create.mutateAsync({
        name: name.trim(),
        environment,
        tier,
        postgresVersion,
      });
      toast.success(`Created ${project.name}`, {
        description: 'Provisioning will be available soon.',
      });
      onOpenChange(false);
      reset();
      router.push(projectHref(orgSlug, project));
    } catch {
      // Shown below.
    }
  };

  const error =
    create.error && !isVerificationRequired(create.error) ? describeError(create.error) : null;

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (create.isPending) return;
        if (!nextOpen) reset();
        onOpenChange(nextOpen);
      }}
    >
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>New project</DialogTitle>
          <DialogDescription aria-live="polite">
            Step {step + 1} of {STEPS.length}: {STEPS[step]}
          </DialogDescription>
        </DialogHeader>

        <ol className="flex gap-2" aria-hidden="true">
          {STEPS.map((label, index) => (
            <li
              key={label}
              className={
                index <= step
                  ? 'bg-primary h-1 flex-1 rounded-full'
                  : 'bg-muted h-1 flex-1 rounded-full'
              }
            />
          ))}
        </ol>

        {(!isVerified || isVerificationRequired(create.error)) && (
          <VerifyEmailNotice action="create projects" />
        )}

        {step === 0 && (
          <div className="flex flex-col gap-5">
            <div className="flex flex-col gap-2">
              <Label htmlFor={nameId}>Project name</Label>
              <Input
                id={nameId}
                value={name}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), next())}
                aria-invalid={nameError ? true : undefined}
                aria-describedby={nameError ? `${nameId}-error` : undefined}
                placeholder="Billing service"
                autoComplete="off"
              />
              {nameError && (
                <p id={`${nameId}-error`} className="text-destructive text-sm">
                  {nameError}
                </p>
              )}
            </div>
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-2 text-sm font-medium">Environment</legend>
              <RadioGroup
                value={environment}
                onValueChange={(v) => setEnvironment(v as ProjectEnvironment)}
                className="grid gap-3 sm:grid-cols-2"
              >
                {PROJECT_ENVIRONMENTS.map((env) => (
                  <ChoiceCard
                    key={env}
                    value={env}
                    title={PROJECT_ENVIRONMENT_LABELS[env]}
                    description={ENVIRONMENT_HINTS[env]}
                  />
                ))}
              </RadioGroup>
            </fieldset>
          </div>
        )}

        {step === 1 && (
          <div className="flex flex-col gap-5">
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-2 text-sm font-medium">Tier</legend>
              <RadioGroup
                value={tier}
                onValueChange={(v) => setTier(v as ProjectTier)}
                className="grid gap-3 sm:grid-cols-2"
              >
                {PROJECT_TIERS.map((t) => (
                  <ChoiceCard
                    key={t}
                    value={t}
                    title={PROJECT_TIER_DETAILS[t].label}
                    description={PROJECT_TIER_DETAILS[t].summary}
                    features={TIER_FEATURES[t]}
                  />
                ))}
              </RadioGroup>
            </fieldset>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="flex flex-col gap-2">
                <Label htmlFor="postgres-version">Postgres version</Label>
                <Select
                  value={postgresVersion}
                  onValueChange={(v) => setPostgresVersion(v as PostgresVersion)}
                >
                  <SelectTrigger id="postgres-version" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {POSTGRES_VERSIONS.map((v) => (
                      <SelectItem key={v} value={v}>
                        Postgres {v}
                        {v === DEFAULT_POSTGRES_VERSION ? ' (latest)' : ''}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="flex flex-col gap-2">
                <span className="text-sm font-medium">Region</span>
                <span className="bg-muted/50 flex h-9 items-center gap-2 rounded-md border px-3 text-sm">
                  <IconWorld className="text-muted-foreground size-4" aria-hidden="true" />
                  {regionLabel('REGION_DEFAULT')}
                </span>
              </div>
            </div>
          </div>
        )}

        {step === 2 && (
          <dl className="grid grid-cols-[8rem_1fr] gap-x-4 gap-y-3 rounded-lg border p-4 text-sm">
            <dt className="text-muted-foreground">Name</dt>
            <dd className="font-medium">{name.trim()}</dd>
            <dt className="text-muted-foreground">Environment</dt>
            <dd>{PROJECT_ENVIRONMENT_LABELS[environment]}</dd>
            <dt className="text-muted-foreground">Tier</dt>
            <dd>{PROJECT_TIER_DETAILS[tier].label}</dd>
            <dt className="text-muted-foreground">Postgres</dt>
            <dd>{postgresVersion}</dd>
            <dt className="text-muted-foreground">Region</dt>
            <dd>{regionLabel('REGION_DEFAULT')}</dd>
            <dt className="text-muted-foreground">Status</dt>
            <dd>Queued, then provisioned automatically. Usually ready in under a minute.</dd>
          </dl>
        )}

        <FormError message={error} />

        <DialogFooter className="gap-2">
          {step > 0 && (
            <Button
              variant="outline"
              onClick={() => setStep((s) => s - 1)}
              disabled={create.isPending}
            >
              Back
            </Button>
          )}
          {step < STEPS.length - 1 ? (
            <Button onClick={next}>Continue</Button>
          ) : (
            <Button onClick={onCreate} disabled={create.isPending || !isVerified}>
              {create.isPending && <Spinner label="Creating" />}
              Create project
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
