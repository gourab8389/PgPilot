import type {
  EditorBootstrap,
  EditorApplyInput,
  EditorApplyResult,
  EditorExportInput,
  EditorGraph,
  EditorImportOptions,
  EditorImportResult,
  EditorPage,
  EditorPageInput,
  EditorStructureInput,
  EditorStructurePlan,
  EditorTable,
} from '@pg-pilot/types';
import { apiRawRequest, apiRequest } from '@/lib/api/client';
const base = (org: string, project: string) =>
  `/v1/orgs/${encodeURIComponent(org)}/projects/${encodeURIComponent(project)}/tables`;
export interface TableView {
  id: string;
  schemaName: string;
  tableName: string;
  name: string;
  settings: Record<string, unknown>;
}
export interface SchemaChange {
  id: string;
  summary: string;
  sqlText: string;
  success: boolean;
  createdAt: string;
  actor: { name: string };
}
export const tableApi = {
  bootstrap: (org: string, project: string) =>
    apiRequest<EditorBootstrap>(base(org, project) + '/bootstrap'),
  catalog: (org: string, project: string) => apiRequest<EditorTable[]>(base(org, project)),
  graph: (org: string, project: string) =>
    apiRequest<EditorGraph>(`${base(org, project)}/schema/details`),
  page: (org: string, project: string, input: EditorPageInput) =>
    apiRequest<EditorPage>(`${base(org, project)}/rows/page`, { method: 'POST', body: input }),
  apply: (org: string, project: string, input: EditorApplyInput) =>
    apiRequest<EditorApplyResult>(`${base(org, project)}/rows/apply`, {
      method: 'POST',
      body: input,
    }),
  lookup: (
    org: string,
    project: string,
    input: { schema: string; table: string; column: string; search: string; labelColumn?: string },
  ) =>
    apiRequest<{ options: { value: string | null; label: string | null }[] }>(
      `${base(org, project)}/rows/lookup`,
      { method: 'POST', body: input },
    ),
  preview: (org: string, project: string, input: EditorStructureInput) =>
    apiRequest<EditorStructurePlan>(`${base(org, project)}/structure/preview`, {
      method: 'POST',
      body: input,
    }),
  structure: (org: string, project: string, input: EditorStructureInput) =>
    apiRequest<EditorStructurePlan>(`${base(org, project)}/structure/apply`, {
      method: 'POST',
      body: input,
    }),
  history: (org: string, project: string) =>
    apiRequest<SchemaChange[]>(`${base(org, project)}/schema-history`),
  views: (org: string, project: string) => apiRequest<TableView[]>(`${base(org, project)}/views`),
  saveView: (org: string, project: string, input: Omit<TableView, 'id'>) =>
    apiRequest<TableView>(`${base(org, project)}/views`, { method: 'POST', body: input }),
  deleteView: (org: string, project: string, id: string) =>
    apiRequest<void>(`${base(org, project)}/views/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  cancel: (org: string, project: string, queryId: string) =>
    apiRequest<{ cancelled: boolean }>(
      `${base(org, project).slice(0, -7)}/query/${encodeURIComponent(queryId)}/cancel`,
      { method: 'POST' },
    ),
  async import(
    org: string,
    project: string,
    input: EditorImportOptions,
    file: File,
    dryRun: boolean,
  ) {
    const bytes = new TextEncoder().encode(JSON.stringify(input));
    let encoded = '';
    for (const byte of bytes) encoded += String.fromCharCode(byte);
    const metadata = btoa(encoded).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
    const response = await apiRawRequest(
      `${base(org, project)}/import/${dryRun ? 'validate' : 'run'}`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/octet-stream',
          'x-spernix-table-metadata': metadata,
        },
        body: file,
      },
    );
    return (await response.json()) as EditorImportResult;
  },
  export: (org: string, project: string, input: EditorExportInput) =>
    apiRawRequest(`${base(org, project)}/rows/export`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    }),
  migration: (org: string, project: string) =>
    apiRawRequest(`${base(org, project)}/schema/migration.sql`, { method: 'GET' }),
};
export async function download(response: Response, name: string) {
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
