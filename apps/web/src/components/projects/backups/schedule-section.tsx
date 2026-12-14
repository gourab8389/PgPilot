'use client';

import { BACKUP_LIMITS, type BackupSchedulePreset } from '@pg-pilot/types';
import { useState } from 'react';
import { toast } from 'sonner';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { describeError } from '@/lib/api/describe-error';
import type { BackupSchedule } from '@/lib/api/endpoints';
import { hourInLocalTime } from '@/lib/backups/format';
import { useBackupMutations, useSchedule } from '@/lib/backups/queries';
import { formatDateTime } from '@/lib/format';

/** Automatic backups: on or off, daily or weekly, at an hour, kept for some days. */
export function ScheduleSection({ orgSlug, projectRef }: { orgSlug: string; projectRef: string }) {
  const schedule = useSchedule(orgSlug, projectRef, true);
  return (
    <Card className="shadow-card">
      <CardHeader>
        <CardTitle>Automatic backups</CardTitle>
        <CardDescription>
          Take a full backup on a schedule and delete the ones older than the retention period.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {schedule.isPending && <Skeleton className="h-32 w-full" />}
        {schedule.isError && (
          <Alert variant="destructive">
            <AlertTitle>Could not load the schedule</AlertTitle>
            <AlertDescription>{describeError(schedule.error)}</AlertDescription>
          </Alert>
        )}
        {schedule.data && (
          <ScheduleForm
            key={`${schedule.data.enabled}-${schedule.data.preset}-${schedule.data.hourUtc}-${schedule.data.retentionDays}`}
            orgSlug={orgSlug}
            projectRef={projectRef}
            schedule={schedule.data}
          />
        )}
      </CardContent>
    </Card>
  );
}

function ScheduleForm({
  orgSlug,
  projectRef,
  schedule,
}: {
  orgSlug: string;
  projectRef: string;
  schedule: BackupSchedule;
}) {
  const { saveSchedule } = useBackupMutations(orgSlug, projectRef);
  const [enabled, setEnabled] = useState(schedule.enabled);
  const [preset, setPreset] = useState<BackupSchedulePreset>(schedule.preset);
  const [hourUtc, setHourUtc] = useState(schedule.hourUtc);
  const [retention, setRetention] = useState(String(schedule.retentionDays));
  const days = Number(retention);
  const valid =
    Number.isInteger(days) &&
    days >= BACKUP_LIMITS.retentionDays.min &&
    days <= BACKUP_LIMITS.retentionDays.max;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    try {
      await saveSchedule.mutateAsync({ enabled, preset, hourUtc, retentionDays: days });
      toast.success(enabled ? 'Automatic backups are on' : 'Automatic backups are off');
    } catch (error) {
      toast.error(describeError(error));
    }
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-5">
      <label className="flex items-center gap-3 text-sm font-medium">
        <input
          type="checkbox"
          role="switch"
          checked={enabled}
          onChange={(event) => setEnabled(event.target.checked)}
          className="accent-primary size-4"
        />
        Enable automatic backups
      </label>

      <div className="grid gap-4 md:grid-cols-3">
        <div className="flex flex-col gap-2">
          <Label htmlFor="schedule-preset">How often</Label>
          <Select
            value={preset}
            onValueChange={(value) => setPreset(value as BackupSchedulePreset)}
          >
            <SelectTrigger id="schedule-preset" className="w-full" disabled={!enabled}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="DAILY">Every day</SelectItem>
              <SelectItem value="WEEKLY">Every week (Sundays)</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="schedule-hour">At what time</Label>
          <Select value={String(hourUtc)} onValueChange={(value) => setHourUtc(Number(value))}>
            <SelectTrigger id="schedule-hour" className="w-full" disabled={!enabled}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {Array.from({ length: 24 }, (_, hour) => (
                <SelectItem key={hour} value={String(hour)}>
                  {hourInLocalTime(hour)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="schedule-retention">Keep for (days)</Label>
          <Input
            id="schedule-retention"
            type="number"
            min={BACKUP_LIMITS.retentionDays.min}
            max={BACKUP_LIMITS.retentionDays.max}
            value={retention}
            disabled={!enabled}
            aria-invalid={!valid}
            onChange={(event) => setRetention(event.target.value)}
          />
          {!valid && (
            <p className="text-destructive text-xs">
              Choose between {BACKUP_LIMITS.retentionDays.min} and {BACKUP_LIMITS.retentionDays.max}{' '}
              days.
            </p>
          )}
        </div>
      </div>

      <dl className="text-muted-foreground grid gap-1 text-sm sm:grid-cols-2">
        <div>
          <dt className="inline font-medium">Last run: </dt>
          <dd className="inline">
            {schedule.lastRunAt ? formatDateTime(schedule.lastRunAt) : 'Never'}
          </dd>
        </div>
        <div>
          <dt className="inline font-medium">Next run: </dt>
          <dd className="inline">
            {schedule.enabled && schedule.nextRunAt ? formatDateTime(schedule.nextRunAt) : 'Off'}
          </dd>
        </div>
      </dl>

      <div>
        <Button type="submit" disabled={!valid || saveSchedule.isPending}>
          Save schedule
        </Button>
      </div>
    </form>
  );
}
