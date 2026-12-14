'use client';

import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import {
  ChevronLeft,
  Copy,
  Download,
  File as FileIcon,
  Folder,
  FolderPlus,
  Globe,
  IconBucket,
  Image as ImageIcon,
  Loader2,
  MoreHorizontal,
  Pencil,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  X,
} from '@/components/icons';
import { ConfirmDialog } from '@/components/org/confirm-dialog';
import { StatePanel } from '@/components/states/states';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from '@/components/ui/breadcrumb';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { describeError } from '@/lib/api/describe-error';
import { storageApi, type StorageFile } from '@/lib/api/endpoints';
import { formatBytes } from '@/lib/backups/format';
import { formatDateTime } from '@/lib/format';
import { useOrgAccess } from '@/lib/orgs/queries';
import { useProject } from '@/lib/projects/queries';
import { crumbs, fileKind, parentPrefix } from '@/lib/storage/format';
import { useBucket, useFileMutations, useFiles } from '@/lib/storage/queries';
import { UploadCancelled, uploadFile } from '@/lib/storage/upload';
import { UsageBar } from './usage-bar';

interface UploadTask {
  id: string;
  name: string;
  key: string;
  size: number;
  loaded: number;
  status: 'queued' | 'uploading' | 'done' | 'error' | 'cancelled';
  error?: string;
  controller: AbortController;
  file: File;
}

const lastSegment = (key: string) => key.replace(/\/$/, '').split('/').pop() ?? key;
let uploadCounter = 0;

/** Folders and files of one bucket, with direct-to-storage uploads. */
export function FileBrowser({
  orgSlug,
  projectSlug,
  bucketName,
}: {
  orgSlug: string;
  projectSlug: string;
  bucketName: string;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const prefix = params.get('prefix') ?? '';
  const { can } = useOrgAccess(orgSlug);
  const { data: project } = useProject(orgSlug, projectSlug);
  const projectRef = project?.ref ?? '';
  const bucket = useBucket(orgSlug, projectRef, bucketName, projectRef !== '');
  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(search), 300);
    return () => clearTimeout(timer);
  }, [search]);
  const listPrefix = `${prefix}${debounced}`;
  const files = useFiles(orgSlug, projectRef, bucketName, listPrefix);
  const mutations = useFileMutations(orgSlug, projectRef, bucketName);

  const [uploads, setUploads] = useState<UploadTask[]>([]);
  const [dragging, setDragging] = useState(false);
  const [preview, setPreview] = useState<StorageFile | null>(null);
  const [renaming, setRenaming] = useState<{ key: string; folder: boolean } | null>(null);
  const [deleting, setDeleting] = useState<{ key: string; folder: boolean } | null>(null);
  const [newFolder, setNewFolder] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const running = useRef(0);

  const goto = useCallback(
    (next: string) => {
      setSearch('');
      router.push(next ? `${pathname}?prefix=${encodeURIComponent(next)}` : pathname);
    },
    [pathname, router],
  );

  const update = (id: string, patch: Partial<UploadTask>) =>
    setUploads((list) => list.map((task) => (task.id === id ? { ...task, ...patch } : task)));

  /** Two uploads at a time; the rest wait their turn. */
  const pump = useCallback(
    (queue: UploadTask[]) => {
      const next = () => {
        while (running.current < 2 && queue.length > 0) {
          const task = queue.shift()!;
          if (task.controller.signal.aborted) continue;
          running.current += 1;
          update(task.id, { status: 'uploading' });
          void uploadFile(
            { org: orgSlug, project: projectRef, bucket: bucketName },
            task.file,
            task.key,
            (loaded) => update(task.id, { loaded }),
            task.controller.signal,
          )
            .then(() => {
              update(task.id, { status: 'done', loaded: task.size });
              mutations.refresh();
            })
            .catch((error: unknown) => {
              if (error instanceof UploadCancelled) update(task.id, { status: 'cancelled' });
              else update(task.id, { status: 'error', error: describeError(error) });
            })
            .finally(() => {
              running.current -= 1;
              next();
            });
        }
      };
      next();
    },
    [bucketName, mutations, orgSlug, projectRef],
  );

  const addFiles = useCallback(
    (list: File[]) => {
      if (list.length === 0) return;
      const tasks: UploadTask[] = list.map((file) => ({
        id: `up-${++uploadCounter}`,
        name: file.name,
        key: `${prefix}${file.name}`,
        size: file.size,
        loaded: 0,
        status: 'queued',
        controller: new AbortController(),
        file,
      }));
      setUploads((current) => [...tasks, ...current]);
      pump([...tasks]);
    },
    [prefix, pump],
  );

  const retry = (task: UploadTask) => {
    const fresh: UploadTask = {
      ...task,
      id: `up-${++uploadCounter}`,
      status: 'queued',
      loaded: 0,
      error: undefined,
      controller: new AbortController(),
    };
    setUploads((list) => [fresh, ...list.filter((entry) => entry.id !== task.id)]);
    pump([fresh]);
  };

  const flat = useMemo(() => {
    const folders = new Set<string>();
    const items: StorageFile[] = [];
    for (const page of files.data?.pages ?? []) {
      page.folders.forEach((folder) => folders.add(folder));
      items.push(...page.files);
    }
    return { folders: [...folders], files: items };
  }, [files.data]);

  const writable = can('storage.write');
  const deletable = can('storage.delete');
  const busy = uploads.some((task) => task.status === 'uploading' || task.status === 'queued');

  if (bucket.isError) {
    return (
      <StatePanel
        icon={<IconBucket className="size-6" aria-hidden="true" />}
        title="Bucket not found"
        description="It may have been deleted."
      >
        <Button asChild variant="outline">
          <Link href={`/dashboard/${orgSlug}/projects/${projectSlug}/storage`}>Back to storage</Link>
        </Button>
      </StatePanel>
    );
  }

  const copyUrl = async (key: string) => {
    try {
      const link = await storageApi.downloadUrl(orgSlug, projectRef, bucketName, { path: key });
      await navigator.clipboard.writeText(link.publicUrl ?? link.url);
      toast.success(
        link.publicUrl ? 'Public URL copied' : 'Link copied. It stops working after 5 minutes.',
      );
    } catch (error) {
      toast.error(describeError(error));
    }
  };

  const download = async (key: string) => {
    try {
      const link = await storageApi.downloadUrl(orgSlug, projectRef, bucketName, {
        path: key,
        download: true,
      });
      window.location.assign(link.url);
    } catch (error) {
      toast.error(describeError(error));
    }
  };

  const confirmDelete = async () => {
    if (!deleting) return;
    try {
      await mutations.remove.mutateAsync(deleting.key);
      toast.success(`${lastSegment(deleting.key)} deleted`);
      setDeleting(null);
    } catch (error) {
      toast.error(describeError(error));
      setDeleting(null);
    }
  };

  const empty =
    files.isSuccess && flat.folders.length === 0 && flat.files.length === 0 && !files.isFetching;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 flex-col gap-2">
          <Breadcrumb>
            <BreadcrumbList>
              <BreadcrumbItem>
                <BreadcrumbLink asChild>
                  <Link href={`/dashboard/${orgSlug}/projects/${projectSlug}/storage`}>
                    <ChevronLeft className="mr-1 inline size-3.5" aria-hidden="true" />
                    Storage
                  </Link>
                </BreadcrumbLink>
              </BreadcrumbItem>
              <BreadcrumbSeparator />
              <BreadcrumbItem>
                {prefix === '' ? (
                  <BreadcrumbPage>{bucketName}</BreadcrumbPage>
                ) : (
                  <BreadcrumbLink asChild>
                    <button type="button" onClick={() => goto('')}>
                      {bucketName}
                    </button>
                  </BreadcrumbLink>
                )}
              </BreadcrumbItem>
              {crumbs(prefix).map((crumb, index, all) => (
                <BreadcrumbItem key={crumb.prefix}>
                  <BreadcrumbSeparator />
                  {index === all.length - 1 ? (
                    <BreadcrumbPage>{crumb.name}</BreadcrumbPage>
                  ) : (
                    <BreadcrumbLink asChild>
                      <button type="button" onClick={() => goto(crumb.prefix)}>
                        {crumb.name}
                      </button>
                    </BreadcrumbLink>
                  )}
                </BreadcrumbItem>
              ))}
            </BreadcrumbList>
          </Breadcrumb>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="truncate text-2xl font-semibold tracking-tight">{bucketName}</h1>
            {bucket.data?.public && (
              <Badge variant="outline" className="gap-1 text-amber-600 dark:text-amber-400">
                <Globe className="size-3" aria-hidden="true" />
                Public
              </Badge>
            )}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {writable && (
            <>
              <Button variant="outline" onClick={() => setNewFolder(true)}>
                <FolderPlus aria-hidden="true" />
                New folder
              </Button>
              <Button onClick={() => input.current?.click()}>
                <Upload aria-hidden="true" />
                Upload files
              </Button>
              <input
                ref={input}
                type="file"
                multiple
                hidden
                aria-label="Choose files to upload"
                data-testid="file-input"
                onChange={(event) => {
                  addFiles([...(event.target.files ?? [])]);
                  event.target.value = '';
                }}
              />
            </>
          )}
        </div>
      </div>

      {bucket.data && (
        <UsageBar
          className="max-w-md"
          label="Bucket space"
          used={bucket.data.bytesUsed}
          limit={bucket.data.sizeLimitBytes}
        />
      )}

      <div className="relative max-w-sm">
        <Search
          className="text-muted-foreground absolute top-2.5 left-2.5 size-4"
          aria-hidden="true"
        />
        <Input
          className="pl-8"
          placeholder="Search by name prefix"
          aria-label="Search files by name prefix"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      </div>

      {uploads.length > 0 && (
        <UploadList
          uploads={uploads}
          onCancel={(task) => task.controller.abort()}
          onRetry={retry}
          onClear={() =>
            setUploads((list) => list.filter((t) => t.status === 'uploading' || t.status === 'queued'))
          }
          busy={busy}
        />
      )}

      <Card
        className={`shadow-card transition-colors ${dragging ? 'border-primary bg-primary/5' : ''}`}
        data-testid="drop-zone"
        onDragEnter={(event) => {
          if (!writable) return;
          event.preventDefault();
          setDragging(true);
        }}
        onDragOver={(event) => {
          if (!writable) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = 'copy';
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
        }}
        onDrop={(event) => {
          if (!writable) return;
          event.preventDefault();
          setDragging(false);
          addFiles([...event.dataTransfer.files]);
        }}
      >
        <CardContent>
          {files.isPending && <Skeleton className="h-40 w-full" />}
          {files.isError && (
            <Alert variant="destructive">
              <AlertTitle>Could not load files</AlertTitle>
              <AlertDescription>
                {describeError(files.error)}{' '}
                <Button variant="link" className="h-auto p-0" onClick={() => void files.refetch()}>
                  <RefreshCw aria-hidden="true" />
                  Try again
                </Button>
              </AlertDescription>
            </Alert>
          )}
          {empty && (
            <div className="text-muted-foreground flex flex-col items-center gap-2 py-12 text-center text-sm">
              <Upload className="size-8" aria-hidden="true" />
              <p className="text-foreground font-medium">
                {listPrefix === '' ? 'This bucket is empty' : 'Nothing here'}
              </p>
              <p>
                {writable
                  ? 'Drag files here, or use Upload files.'
                  : 'Files uploaded by others will show up here.'}
              </p>
              {prefix !== '' && (
                <Button variant="outline" size="sm" onClick={() => goto(parentPrefix(prefix.slice(0, -1)))}>
                  Up one folder
                </Button>
              )}
            </div>
          )}
          {(flat.folders.length > 0 || flat.files.length > 0) && (
            <Table aria-label="Files">
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead className="text-right">Size</TableHead>
                  <TableHead className="hidden sm:table-cell">Modified</TableHead>
                  <TableHead className="text-right">
                    <span className="sr-only">Actions</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {flat.folders.map((folder) => (
                  <TableRow key={folder}>
                    <TableCell>
                      <button
                        type="button"
                        className="flex items-center gap-2 font-medium hover:underline"
                        onClick={() => goto(folder)}
                      >
                        <Folder className="text-muted-foreground size-4" aria-hidden="true" />
                        {lastSegment(folder)}
                      </button>
                    </TableCell>
                    <TableCell className="text-muted-foreground text-right">—</TableCell>
                    <TableCell className="text-muted-foreground hidden sm:table-cell">—</TableCell>
                    <TableCell>
                      <div className="flex justify-end">
                        {deletable && (
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label={`Delete folder ${lastSegment(folder)}`}
                            onClick={() => setDeleting({ key: folder, folder: true })}
                          >
                            <Trash2 aria-hidden="true" />
                          </Button>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
                {flat.files.map((file) => (
                  <TableRow key={file.key}>
                    <TableCell className="max-w-0 min-w-40">
                      <button
                        type="button"
                        className="flex max-w-full items-center gap-2 text-left hover:underline"
                        onClick={() =>
                          fileKind(file.name) === 'other' ? void download(file.key) : setPreview(file)
                        }
                      >
                        {fileKind(file.name) === 'image' ? (
                          <ImageIcon className="text-muted-foreground size-4 shrink-0" aria-hidden="true" />
                        ) : (
                          <FileIcon className="text-muted-foreground size-4 shrink-0" aria-hidden="true" />
                        )}
                        <span className="truncate">{file.name}</span>
                      </button>
                    </TableCell>
                    <TableCell className="text-right whitespace-nowrap tabular-nums">
                      {formatBytes(file.size)}
                    </TableCell>
                    <TableCell className="hidden whitespace-nowrap sm:table-cell">
                      {formatDateTime(file.lastModified)}
                    </TableCell>
                    <TableCell>
                      <div className="flex justify-end">
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button variant="ghost" size="icon" aria-label={`Actions for ${file.name}`}>
                              <MoreHorizontal aria-hidden="true" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            {fileKind(file.name) !== 'other' && (
                              <DropdownMenuItem onSelect={() => setPreview(file)}>
                                <ImageIcon aria-hidden="true" />
                                Preview
                              </DropdownMenuItem>
                            )}
                            <DropdownMenuItem onSelect={() => void download(file.key)}>
                              <Download aria-hidden="true" />
                              Download
                            </DropdownMenuItem>
                            <DropdownMenuItem onSelect={() => void copyUrl(file.key)}>
                              <Copy aria-hidden="true" />
                              Copy URL
                            </DropdownMenuItem>
                            {writable && (
                              <DropdownMenuItem
                                onSelect={() => setRenaming({ key: file.key, folder: false })}
                              >
                                <Pencil aria-hidden="true" />
                                Rename or move
                              </DropdownMenuItem>
                            )}
                            {deletable && (
                              <>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem
                                  variant="destructive"
                                  onSelect={() => setDeleting({ key: file.key, folder: false })}
                                >
                                  <Trash2 aria-hidden="true" />
                                  Delete
                                </DropdownMenuItem>
                              </>
                            )}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          {files.hasNextPage && (
            <div className="mt-4 flex justify-center">
              <Button
                variant="outline"
                disabled={files.isFetchingNextPage}
                onClick={() => void files.fetchNextPage()}
              >
                {files.isFetchingNextPage && <Loader2 className="animate-spin" aria-hidden="true" />}
                Load more
              </Button>
            </div>
          )}
          {writable && !empty && (
            <p className="text-muted-foreground mt-4 text-center text-xs">
              Drop files anywhere on this list to upload them to{' '}
              {prefix === '' ? 'the top of the bucket' : prefix}.
            </p>
          )}
        </CardContent>
      </Card>

      <PreviewDialog
        file={preview}
        onClose={() => setPreview(null)}
        orgSlug={orgSlug}
        projectRef={projectRef}
        bucket={bucketName}
        onDownload={(key) => void download(key)}
      />
      <RenameDialog
        target={renaming}
        onClose={() => setRenaming(null)}
        onSubmit={async (from, to) => {
          try {
            await mutations.move.mutateAsync({ from, to });
            toast.success('File moved');
            setRenaming(null);
          } catch (error) {
            toast.error(describeError(error));
          }
        }}
        pending={mutations.move.isPending}
      />
      <NewFolderDialog
        open={newFolder}
        onOpenChange={setNewFolder}
        prefix={prefix}
        pending={mutations.folder.isPending}
        onSubmit={async (path) => {
          try {
            await mutations.folder.mutateAsync(path);
            setNewFolder(false);
          } catch (error) {
            toast.error(describeError(error));
          }
        }}
      />
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={deleting?.folder ? 'Delete this folder?' : 'Delete this file?'}
        description={
          <>
            <span className="font-mono">{deleting ? lastSegment(deleting.key) : ''}</span> will be
            removed permanently.
            {deleting?.folder ? ' Only empty folders can be deleted.' : ''}
          </>
        }
        confirmLabel="Delete"
        destructive
        pending={mutations.remove.isPending}
        onConfirm={() => void confirmDelete()}
      />
    </div>
  );
}

function UploadList({
  uploads,
  onCancel,
  onRetry,
  onClear,
  busy,
}: {
  uploads: UploadTask[];
  onCancel: (task: UploadTask) => void;
  onRetry: (task: UploadTask) => void;
  onClear: () => void;
  busy: boolean;
}) {
  return (
    <Card className="shadow-card" data-testid="upload-list">
      <CardContent className="flex flex-col gap-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold">Uploads</h2>
          {!busy && (
            <Button variant="ghost" size="sm" onClick={onClear}>
              Clear
            </Button>
          )}
        </div>
        <ul className="flex flex-col gap-3" aria-live="polite">
          {uploads.map((task) => {
            const share = task.size === 0 ? 100 : Math.round((task.loaded / task.size) * 100);
            return (
              <li key={task.id} className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between gap-2 text-sm">
                  <span className="truncate">{task.name}</span>
                  <span className="text-muted-foreground shrink-0 text-xs">
                    {task.status === 'done'
                      ? 'Uploaded'
                      : task.status === 'error'
                        ? 'Failed'
                        : task.status === 'cancelled'
                          ? 'Cancelled'
                          : task.status === 'queued'
                            ? 'Waiting'
                            : `${share}%`}
                  </span>
                  {(task.status === 'uploading' || task.status === 'queued') && (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-6"
                      aria-label={`Cancel upload of ${task.name}`}
                      onClick={() => onCancel(task)}
                    >
                      <X aria-hidden="true" />
                    </Button>
                  )}
                  {(task.status === 'error' || task.status === 'cancelled') && (
                    <Button variant="ghost" size="sm" onClick={() => onRetry(task)}>
                      Retry
                    </Button>
                  )}
                </div>
                <div
                  role="progressbar"
                  aria-label={`Upload progress for ${task.name}`}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={task.status === 'done' ? 100 : share}
                  className="bg-muted h-1.5 w-full overflow-hidden rounded-full"
                >
                  <div
                    className={`h-full rounded-full transition-all ${task.status === 'error' ? 'bg-destructive' : task.status === 'done' ? 'bg-emerald-500' : 'bg-primary'}`}
                    style={{ width: `${task.status === 'done' ? 100 : share}%` }}
                  />
                </div>
                {task.error && <p className="text-destructive text-xs">{task.error}</p>}
              </li>
            );
          })}
        </ul>
      </CardContent>
    </Card>
  );
}

function PreviewDialog({
  file,
  onClose,
  orgSlug,
  projectRef,
  bucket,
  onDownload,
}: {
  file: StorageFile | null;
  onClose: () => void;
  orgSlug: string;
  projectRef: string;
  bucket: string;
  onDownload: (key: string) => void;
}) {
  return (
    <Dialog open={file !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        {file && (
          <Preview
            key={file.key}
            file={file}
            orgSlug={orgSlug}
            projectRef={projectRef}
            bucket={bucket}
            onDownload={onDownload}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

const TEXT_PREVIEW_LIMIT = 200 * 1024;

function Preview({
  file,
  orgSlug,
  projectRef,
  bucket,
  onDownload,
}: {
  file: StorageFile;
  orgSlug: string;
  projectRef: string;
  bucket: string;
  onDownload: (key: string) => void;
}) {
  const kind = fileKind(file.name);
  const [url, setUrl] = useState<string | null>(null);
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const link = await storageApi.downloadUrl(orgSlug, projectRef, bucket, { path: file.key });
        if (cancelled) return;
        setUrl(link.url);
        if (kind === 'text') {
          if (file.size > TEXT_PREVIEW_LIMIT) {
            setError('This file is too large to preview. Download it instead.');
            return;
          }
          const response = await fetch(link.url);
          if (!response.ok) throw new Error(`The storage service answered ${response.status}`);
          const body = await response.text();
          if (!cancelled) setText(body);
        }
      } catch (failure) {
        if (!cancelled) setError(describeError(failure));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [bucket, file.key, file.size, kind, orgSlug, projectRef]);

  return (
    <div className="flex flex-col gap-4">
      <DialogHeader>
        <DialogTitle className="truncate">{file.name}</DialogTitle>
        <DialogDescription>
          {formatBytes(file.size)} · modified {formatDateTime(file.lastModified)}
        </DialogDescription>
      </DialogHeader>
      {error && (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      )}
      {!error && kind === 'image' && url && (
        // eslint-disable-next-line @next/next/no-img-element -- a short lived signed URL
        <img src={url} alt={file.name} className="max-h-[60vh] w-full rounded-lg object-contain" />
      )}
      {!error && kind === 'text' && (
        <pre
          className="bg-muted max-h-[60vh] overflow-auto rounded-lg p-4 text-xs"
          tabIndex={0}
          aria-label={`Contents of ${file.name}`}
        >
          {text ?? 'Loading…'}
        </pre>
      )}
      {!url && !error && <Skeleton className="h-40 w-full" />}
      <DialogFooter>
        <Button variant="outline" onClick={() => onDownload(file.key)}>
          <Download aria-hidden="true" />
          Download
        </Button>
      </DialogFooter>
    </div>
  );
}

function RenameDialog({
  target,
  onClose,
  onSubmit,
  pending,
}: {
  target: { key: string; folder: boolean } | null;
  onClose: () => void;
  onSubmit: (from: string, to: string) => Promise<void>;
  pending: boolean;
}) {
  return (
    <Dialog open={target !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        {target && <RenameForm key={target.key} from={target.key} onClose={onClose} onSubmit={onSubmit} pending={pending} />}
      </DialogContent>
    </Dialog>
  );
}

function RenameForm({
  from,
  onClose,
  onSubmit,
  pending,
}: {
  from: string;
  onClose: () => void;
  onSubmit: (from: string, to: string) => Promise<void>;
  pending: boolean;
}) {
  const [to, setTo] = useState(from);
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void onSubmit(from, to.trim());
      }}
    >
      <DialogHeader>
        <DialogTitle>Rename or move</DialogTitle>
        <DialogDescription>
          Change the name, or add folders to the path to move the file. An existing file is never
          overwritten.
        </DialogDescription>
      </DialogHeader>
      <div className="flex flex-col gap-2">
        <Label htmlFor="rename-path">New path</Label>
        <Input
          id="rename-path"
          value={to}
          autoFocus
          spellCheck={false}
          onChange={(event) => setTo(event.target.value)}
        />
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" disabled={pending || to.trim() === '' || to.trim() === from}>
          {pending && <Loader2 className="animate-spin" aria-hidden="true" />}
          Save
        </Button>
      </DialogFooter>
    </form>
  );
}

function NewFolderDialog({
  open,
  onOpenChange,
  prefix,
  pending,
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  prefix: string;
  pending: boolean;
  onSubmit: (path: string) => Promise<void>;
}) {
  const [name, setName] = useState('');
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setName('');
        onOpenChange(next);
      }}
    >
      <DialogContent className="sm:max-w-md">
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void onSubmit(`${prefix}${name.trim().replace(/^\/+|\/+$/g, '')}`).then(() => setName(''));
          }}
        >
          <DialogHeader>
            <DialogTitle>New folder</DialogTitle>
            <DialogDescription>
              Created inside {prefix === '' ? 'the top of the bucket' : prefix}.
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-2">
            <Label htmlFor="folder-name">Folder name</Label>
            <Input
              id="folder-name"
              value={name}
              autoFocus
              autoComplete="off"
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={pending || name.trim() === ''}>
              Create folder
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
