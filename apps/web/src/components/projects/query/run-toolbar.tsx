'use client';

import { QUERY_LIMITS } from '@pg-pilot/types';
import {
  IconBookmark,
  IconKeyboard,
  IconPlayerPlay,
  IconPlayerStop,
  IconWand,
  Loader2,
} from '@/components/icons';
import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { RunningLabel } from './results-panel';
import type { RunMode } from './types';

export const LIMIT_OPTIONS = [100, 1000, QUERY_LIMITS.maxRows.max] as const;

/** Run, Cancel, mode, limit, format, save and the shortcut help. */
export function RunToolbar({
  running,
  startedAt,
  mode,
  onModeChange,
  canWrite,
  limit,
  onLimitChange,
  onRun,
  onCancel,
  onFormat,
  onSave,
  canSave,
  onShortcuts,
}: {
  running: boolean;
  startedAt: number | null;
  mode: RunMode;
  onModeChange: (mode: RunMode) => void;
  canWrite: boolean;
  limit: number;
  onLimitChange: (limit: number) => void;
  onRun: () => void;
  onCancel: () => void;
  onFormat: () => void;
  onSave: () => void;
  canSave: boolean;
  onShortcuts: () => void;
}) {
  return (
    <div role="toolbar" aria-label="Query" className="flex flex-wrap items-center gap-2">
      {running ? (
        <Button variant="destructive" size="sm" onClick={onCancel}>
          <IconPlayerStop aria-hidden="true" />
          Cancel
        </Button>
      ) : (
        <Button size="sm" onClick={onRun}>
          <IconPlayerPlay aria-hidden="true" />
          Run
        </Button>
      )}
      {running && startedAt !== null && (
        <span role="status" className="text-muted-foreground flex items-center gap-1.5 text-xs">
          <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
          Running… <RunningLabel startedAt={startedAt} />
        </span>
      )}

      <div className="ml-auto flex flex-wrap items-center gap-2">
        {canWrite ? (
          <ModeSelect mode={mode} onChange={onModeChange} disabled={false} />
        ) : (
          <Tooltip>
            <TooltipTrigger asChild>
              {/* A disabled control gets no pointer events: the span carries the tooltip. */}
              <span
                tabIndex={0}
                className="rounded-md outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
              >
                <ModeSelect mode="read" onChange={onModeChange} disabled />
              </span>
            </TooltipTrigger>
            <TooltipContent>Viewers can only run read-only queries.</TooltipContent>
          </Tooltip>
        )}

        <Select value={String(limit)} onValueChange={(value) => onLimitChange(Number(value))}>
          <SelectTrigger size="sm" className="w-[118px]" aria-label="Row limit">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {LIMIT_OPTIONS.map((option) => (
              <SelectItem key={option} value={String(option)}>
                {new Intl.NumberFormat('en-US').format(option)} rows
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Button variant="outline" size="sm" onClick={onFormat}>
          <IconWand aria-hidden="true" />
          Format
        </Button>
        {canSave ? (
          <Button variant="outline" size="sm" onClick={onSave}>
            <IconBookmark aria-hidden="true" />
            Save
          </Button>
        ) : (
          <Tooltip>
            <TooltipTrigger asChild>
              <span
                tabIndex={0}
                className="rounded-md outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
              >
                <Button variant="outline" size="sm" disabled>
                  <IconBookmark aria-hidden="true" />
                  Save
                </Button>
              </span>
            </TooltipTrigger>
            <TooltipContent>Your role cannot save queries.</TooltipContent>
          </Tooltip>
        )}
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Keyboard shortcuts"
          onClick={onShortcuts}
        >
          <IconKeyboard aria-hidden="true" />
        </Button>
      </div>
    </div>
  );
}

function ModeSelect({
  mode,
  onChange,
  disabled,
}: {
  mode: RunMode;
  onChange: (mode: RunMode) => void;
  disabled: boolean;
}) {
  return (
    <Select value={mode} onValueChange={(value) => onChange(value as RunMode)} disabled={disabled}>
      <SelectTrigger size="sm" className="w-[138px]" aria-label="Mode">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="read">Read-only</SelectItem>
        <SelectItem value="write">Read-write</SelectItem>
      </SelectContent>
    </Select>
  );
}
