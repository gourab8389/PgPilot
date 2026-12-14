'use client';

import { useState } from 'react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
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

/** Shown when the API says a write needs confirmation. Roles and Postgres decide the rest. */
export function DangerousStatementDialog({
  sql,
  onConfirm,
  onCancel,
}: {
  sql: string | null;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <AlertDialog open={sql !== null} onOpenChange={(open) => !open && onCancel()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Run this statement?</AlertDialogTitle>
          <AlertDialogDescription>
            It can delete or change a lot of data: DROP, TRUNCATE, or DELETE and UPDATE without a
            WHERE clause. In read-write mode it is committed when it finishes.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <pre
          tabIndex={0}
          aria-label="Statement"
          className="bg-muted max-h-48 overflow-auto rounded-md border p-3 font-mono text-xs whitespace-pre-wrap break-all"
        >
          {sql}
        </pre>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            className="bg-destructive hover:bg-destructive/90 text-white"
            onClick={onConfirm}
          >
            Run anyway
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

const SHORTCUTS: Array<[string, string]> = [
  ['Ctrl/⌘ + Enter', 'Run the query'],
  ['Ctrl/⌘ + Shift + Enter', 'Run the selected text'],
  ['Shift + Alt + F', 'Format SQL'],
  ['Ctrl/⌘ + Space', 'Show autocomplete'],
  ['Ctrl/⌘ + /', 'Comment or uncomment lines'],
  ['Ctrl/⌘ + F', 'Find in the editor'],
  ['Arrow keys', 'Move between result cells'],
  ['Ctrl/⌘ + C', 'Copy the selected result cell'],
  ['Enter', 'Open the selected cell in the viewer'],
  ['Ctrl/⌘ + K', 'Open the command palette'],
];

export function ShortcutsDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Keyboard shortcuts</DialogTitle>
          <DialogDescription>Shortcuts of the query editor.</DialogDescription>
        </DialogHeader>
        <table className="w-full text-sm">
          <caption className="sr-only">Keyboard shortcuts</caption>
          <tbody>
            {SHORTCUTS.map(([keys, what]) => (
              <tr key={keys} className="border-t first:border-t-0">
                <th
                  scope="row"
                  className="py-2 pr-4 text-left font-mono text-xs font-medium whitespace-nowrap"
                >
                  {keys}
                </th>
                <td className="text-muted-foreground py-2">{what}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </DialogContent>
    </Dialog>
  );
}

/** Name (and share switch) for saving a query, or renaming a saved one. */
export function SaveQueryDialog({
  open,
  onOpenChange,
  initialName,
  initialShared,
  title,
  busy,
  onSave,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialName: string;
  initialShared: boolean;
  title: string;
  busy: boolean;
  onSave: (name: string, shared: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <SaveQueryForm
          title={title}
          initialName={initialName}
          initialShared={initialShared}
          busy={busy}
          onSave={onSave}
          onCancel={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  );
}

/** Mounted with the dialog, so its fields start from the initial values on every open. */
function SaveQueryForm({
  title,
  initialName,
  initialShared,
  busy,
  onSave,
  onCancel,
}: {
  title: string;
  initialName: string;
  initialShared: boolean;
  busy: boolean;
  onSave: (name: string, shared: boolean) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState(initialName);
  const [shared, setShared] = useState(initialShared);
  const valid = name.trim().length > 0 && name.trim().length <= 120;
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (valid) onSave(name.trim(), shared);
      }}
      className="flex flex-col gap-4"
    >
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>
          Saved queries are private unless you share them with the project.
        </DialogDescription>
      </DialogHeader>
      <div className="flex flex-col gap-2">
        <Label htmlFor="saved-query-name">Name</Label>
        <Input
          id="saved-query-name"
          value={name}
          maxLength={120}
          onChange={(event) => setName(event.target.value)}
          autoFocus
        />
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={shared}
          onChange={(event) => setShared(event.target.checked)}
          className="accent-primary size-4"
        />
        Share with everyone in this project
      </label>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={!valid || busy}>
          Save
        </Button>
      </DialogFooter>
    </form>
  );
}
