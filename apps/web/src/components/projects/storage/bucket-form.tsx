'use client';

import { useState } from 'react';
import { AlertCircle } from '@/components/icons';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import type { Bucket } from '@/lib/api/endpoints';
import {
  BUCKET_NAME_RULE,
  fromBytes,
  parseMimeList,
  SIZE_UNITS,
  toBytes,
  type SizeUnit,
} from '@/lib/storage/format';

export interface BucketFormValues {
  name: string;
  public: boolean;
  sizeLimitBytes: number | null;
  allowedMimeTypes: string[];
  maxFileSizeBytes: number | null;
}

/** State and validation shared by the create dialog and the settings dialog. */
export function useBucketForm(initial?: Bucket) {
  const limit = fromBytes(initial?.sizeLimitBytes ?? null);
  const file = fromBytes(initial?.maxFileSizeBytes ?? null);
  const [name, setName] = useState(initial?.name ?? '');
  const [isPublic, setPublic] = useState(initial?.public ?? false);
  const [limitAmount, setLimitAmount] = useState(limit.amount);
  const [limitUnit, setLimitUnit] = useState<SizeUnit>(limit.unit);
  const [fileAmount, setFileAmount] = useState(file.amount);
  const [fileUnit, setFileUnit] = useState<SizeUnit>(file.unit === 'GB' ? 'GB' : 'MB');
  const [types, setTypes] = useState((initial?.allowedMimeTypes ?? []).join(', '));

  const nameError =
    initial || name === ''
      ? null
      : BUCKET_NAME_RULE.test(name)
        ? null
        : 'Use 3 to 40 lowercase letters, digits or hyphens, not starting or ending with a hyphen.';

  /** Returns the values, or an error text to show. */
  const read = (): { values: BucketFormValues } | { error: string } => {
    try {
      const values: BucketFormValues = {
        name,
        public: isPublic,
        sizeLimitBytes: toBytes(limitAmount, limitUnit),
        maxFileSizeBytes: toBytes(fileAmount, fileUnit),
        allowedMimeTypes: parseMimeList(types),
      };
      if (
        values.maxFileSizeBytes !== null &&
        values.sizeLimitBytes !== null &&
        values.maxFileSizeBytes > values.sizeLimitBytes
      ) {
        return { error: 'The largest file cannot be bigger than the bucket size limit.' };
      }
      return { values };
    } catch (error) {
      return { error: (error as Error).message };
    }
  };

  return {
    state: {
      name,
      setName,
      isPublic,
      setPublic,
      limitAmount,
      setLimitAmount,
      limitUnit,
      setLimitUnit,
      fileAmount,
      setFileAmount,
      fileUnit,
      setFileUnit,
      types,
      setTypes,
    },
    nameError,
    read,
    ready: initial ? true : BUCKET_NAME_RULE.test(name),
  };
}

type FormState = ReturnType<typeof useBucketForm>['state'];

function SizeField({
  id,
  label,
  hint,
  amount,
  unit,
  onAmount,
  onUnit,
}: {
  id: string;
  label: string;
  hint: string;
  amount: string;
  unit: SizeUnit;
  onAmount: (value: string) => void;
  onUnit: (value: SizeUnit) => void;
}) {
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={id}>{label}</Label>
      <div className="flex gap-2">
        <Input
          id={id}
          inputMode="decimal"
          placeholder="No limit"
          value={amount}
          onChange={(event) => onAmount(event.target.value)}
          aria-describedby={`${id}-hint`}
        />
        <Select value={unit} onValueChange={(value) => onUnit(value as SizeUnit)}>
          <SelectTrigger className="w-24" aria-label={`${label} unit`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {Object.keys(SIZE_UNITS).map((value) => (
              <SelectItem key={value} value={value}>
                {value}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <p id={`${id}-hint`} className="text-muted-foreground text-xs">
        {hint}
      </p>
    </div>
  );
}

/** The fields of a bucket. The name is only editable when creating. */
export function BucketFields({
  state,
  nameError,
  editableName,
  idPrefix,
}: {
  state: FormState;
  nameError: string | null;
  editableName: boolean;
  idPrefix: string;
}) {
  return (
    <div className="flex flex-col gap-5">
      {editableName && (
        <div className="flex flex-col gap-2">
          <Label htmlFor={`${idPrefix}-name`}>Bucket name</Label>
          <Input
            id={`${idPrefix}-name`}
            value={state.name}
            maxLength={40}
            autoFocus
            autoComplete="off"
            spellCheck={false}
            placeholder="avatars"
            aria-invalid={nameError !== null}
            aria-describedby={`${idPrefix}-name-hint`}
            onChange={(event) => state.setName(event.target.value.toLowerCase())}
          />
          <p
            id={`${idPrefix}-name-hint`}
            className={nameError ? 'text-destructive text-xs' : 'text-muted-foreground text-xs'}
          >
            {nameError ?? '3 to 40 characters: lowercase letters, digits and hyphens. Cannot be changed later.'}
          </p>
        </div>
      )}

      <div className="flex flex-col gap-2">
        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            checked={state.isPublic}
            onChange={(event) => state.setPublic(event.target.checked)}
            className="accent-primary mt-0.5 size-4"
          />
          <span>
            <span className="font-medium">Public bucket</span>
            <span className="text-muted-foreground block">
              Anyone with the link can read its files, without signing in.
            </span>
          </span>
        </label>
        {state.isPublic && (
          <Alert variant="destructive">
            <AlertCircle aria-hidden="true" />
            <AlertTitle>Everything in this bucket becomes readable by anyone</AlertTitle>
            <AlertDescription>
              Do not put private files, backups or personal data here. Uploading and deleting still
              need a key or a signed link.
            </AlertDescription>
          </Alert>
        )}
      </div>

      <SizeField
        id={`${idPrefix}-limit`}
        label="Bucket size limit"
        hint="Total space this bucket may use. It also counts toward your plan total."
        amount={state.limitAmount}
        unit={state.limitUnit}
        onAmount={state.setLimitAmount}
        onUnit={state.setLimitUnit}
      />
      <SizeField
        id={`${idPrefix}-file`}
        label="Largest file"
        hint="Files bigger than this are refused before upload starts."
        amount={state.fileAmount}
        unit={state.fileUnit}
        onAmount={state.setFileAmount}
        onUnit={state.setFileUnit}
      />
      <div className="flex flex-col gap-2">
        <Label htmlFor={`${idPrefix}-types`}>Allowed file types</Label>
        <Input
          id={`${idPrefix}-types`}
          value={state.types}
          placeholder="Any type, or e.g. image/*, application/pdf"
          onChange={(event) => state.setTypes(event.target.value)}
          aria-describedby={`${idPrefix}-types-hint`}
          spellCheck={false}
        />
        <p id={`${idPrefix}-types-hint`} className="text-muted-foreground text-xs">
          Separate with commas. Use <code>type/*</code> for a whole family. Leave empty to allow
          everything.
        </p>
      </div>
    </div>
  );
}
