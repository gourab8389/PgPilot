import { Body, Controller, HttpCode, Inject, Module, Param, Post, Req, Res } from '@nestjs/common';
import { z } from 'zod';
import {
  AGENT_SIGNATURE_HEADER,
  validateEditorInput,
  type EditorApplyInput,
  type EditorExportInput,
  type EditorImportOptions,
  type EditorPageInput,
  type EditorSession,
  type EditorStructureInput,
} from '@pg-pilot/types';
import { decodeAgentStream } from '@pg-pilot/types/agent-signing';
import type { Request, Response } from 'express';
import { once } from 'node:events';
import { AgentError } from '../common/agent-error';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { instanceIdSchema } from '../instances/schemas';
import { AGENT_ENV, type AgentEnv } from '../config/env';
import { QueryModule } from '../query/query.module';
import { QueryService } from '../query/query.service';
import { queryRequestSchema } from '../query/schemas';
import { catalog, column, qualified, qi, requireTable } from './catalog';
import { apply, page } from './rows';
import { applyStructure, structurePlan } from './structure';
import { graph } from './graph';
import { bootstrap } from './bootstrap';
import { importRows } from './import';
import { exportRows } from './export';

const sessionSchema = queryRequestSchema.omit({ sql: true, params: true });
const requestSchema = z.object({ session: sessionSchema, input: z.unknown() }).strict();
type RequestBody = { session: EditorSession; input: unknown };
const idPipe = new ZodValidationPipe(instanceIdSchema);
function validate(action: string, input: unknown) {
  try {
    validateEditorInput(action, input);
  } catch {
    throw AgentError.badRequest('Invalid table editor request');
  }
}
async function safe<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof AgentError) throw error;
    const code = (error as { code?: string }).code;
    throw AgentError.badRequest(
      `Table operation failed (${code && /^[A-Z0-9]{5}$/.test(code) ? code : 'database_error'}); no row values are included`,
    );
  }
}

@Controller('v1/instances/:id/tables')
export class TablesController {
  constructor(
    private readonly queries: QueryService,
    @Inject(AGENT_ENV) private readonly env: AgentEnv,
  ) {}
  private run(id: string, action: string, body: RequestBody) {
    validate(action, body.input);
    if (!['catalog', 'bootstrap', 'graph', 'page', 'apply', 'lookup'].includes(action))
      throw AgentError.notFound();
    const mode = action === 'apply' ? 'write' : 'read';
    if (body.session.mode !== mode) throw AgentError.badRequest('Incorrect operation mode');
    return safe(() =>
      this.queries.structured(id, body.session, async (context) => {
        switch (action) {
          case 'catalog':
            return catalog(context);
          case 'bootstrap':
            return bootstrap(context);
          case 'graph':
            return graph(context);
          case 'page':
            return page(context, body.input as EditorPageInput);
          case 'apply':
            return apply(context, body.input as EditorApplyInput);
          default: {
            const input = body.input as {
              schema: string;
              table: string;
              column: string;
              search: string;
              labelColumn?: string;
            };
            const table = await requireTable(context, input.schema, input.table);
            const field = column(table, input.column);
            const label = column(
              table,
              input.labelColumn ??
                table.columns.find((item) => item.kind === 'text' && item.name !== field.name)
                  ?.name ??
                field.name,
            );
            const result = await context.read(
              `SELECT DISTINCT ${qi(field.name)}::text,left(${qi(label.name)}::text,512) FROM ${qualified(table.schema, table.name)} WHERE octet_length(${qi(field.name)}::text)<=65536 AND (${qi(field.name)}::text ILIKE $1 OR ${qi(label.name)}::text ILIKE $1) ORDER BY 1 LIMIT 50`,
              [`%${input.search}%`],
              50,
            );
            return {
              values: result.rows.map((row) => row[0]),
              options: result.rows.map((row) => ({ value: row[0], label: row[1] })),
            };
          }
        }
      }),
    );
  }
  @Post('rows/page')
  @HttpCode(200)
  page(
    @Param('id', idPipe) id: string,
    @Body(new ZodValidationPipe(requestSchema)) body: RequestBody,
  ) {
    return this.run(id, 'page', body);
  }
  @Post('rows/apply')
  @HttpCode(200)
  apply(
    @Param('id', idPipe) id: string,
    @Body(new ZodValidationPipe(requestSchema)) body: RequestBody,
  ) {
    return this.run(id, 'apply', body);
  }
  @Post('rows/lookup')
  @HttpCode(200)
  lookup(
    @Param('id', idPipe) id: string,
    @Body(new ZodValidationPipe(requestSchema)) body: RequestBody,
  ) {
    return this.run(id, 'lookup', body);
  }
  @Post('bootstrap')
  @HttpCode(200)
  bootstrap(
    @Param('id', idPipe) id: string,
    @Body(new ZodValidationPipe(requestSchema)) body: RequestBody,
  ) {
    return this.run(id, 'bootstrap', body);
  }
  @Post('catalog')
  @HttpCode(200)
  catalog(
    @Param('id', idPipe) id: string,
    @Body(new ZodValidationPipe(requestSchema)) body: RequestBody,
  ) {
    return this.run(id, 'catalog', body);
  }
  @Post('graph')
  @HttpCode(200)
  graph(
    @Param('id', idPipe) id: string,
    @Body(new ZodValidationPipe(requestSchema)) body: RequestBody,
  ) {
    return this.run(id, 'graph', body);
  }
  @Post('structure/:action')
  @HttpCode(200)
  structure(
    @Param('id', idPipe) id: string,
    @Param('action') action: string,
    @Body(new ZodValidationPipe(requestSchema)) body: RequestBody,
  ) {
    if (!['preview', 'apply'].includes(action)) throw AgentError.notFound();
    validate(`structure/${action}`, body.input);
    if (body.session.mode !== (action === 'apply' ? 'write' : 'read'))
      throw AgentError.badRequest('Incorrect operation mode');
    const input = body.input as EditorStructureInput;
    return safe(() =>
      this.queries.structured(
        id,
        body.session,
        (context) =>
          action === 'preview' ? structurePlan(context, input) : applyStructure(context, input),
        !(
          action === 'apply' &&
          input.operations.some(
            (operation) => operation.kind === 'createIndex' && operation.concurrently,
          )
        ),
      ),
    );
  }
  @Post('import/:action')
  @HttpCode(200)
  async import(
    @Param('id', idPipe) id: string,
    @Param('action') action: string,
    @Req() req: Request,
  ) {
    if (!['validate', 'run'].includes(action)) throw AgentError.notFound();
    const metadata = req.headers['x-spernix-table-metadata'];
    if (typeof metadata !== 'string' || metadata.length > 8192)
      throw AgentError.badRequest('Invalid import metadata');
    let body: RequestBody;
    try {
      body = requestSchema.parse(JSON.parse(Buffer.from(metadata, 'base64url').toString('utf8')));
    } catch {
      throw AgentError.badRequest('Invalid import metadata');
    }
    validate('import', body.input);
    if (body.session.mode !== 'write') throw AgentError.badRequest('Incorrect operation mode');
    const input = body.input as EditorImportOptions;
    const signature = req.headers[AGENT_SIGNATURE_HEADER];
    if (typeof signature !== 'string') throw AgentError.badRequest('Missing signature');
    const source = decodeAgentStream(req, this.env.AGENT_SHARED_SECRET, signature, input.bytes);
    return safe(() =>
      this.queries.structured(id, body.session, (context) =>
        importRows(context, input, source, action === 'validate'),
      ),
    );
  }
  @Post('rows/export')
  @HttpCode(200)
  async export(
    @Param('id', idPipe) id: string,
    @Body(new ZodValidationPipe(requestSchema)) body: RequestBody,
    @Res() res: Response,
  ) {
    validate('export', body.input);
    if (body.session.mode !== 'read') throw AgentError.badRequest('Incorrect operation mode');
    const input = body.input as EditorExportInput;
    res.setHeader(
      'content-type',
      input.format === 'csv' ? 'text/csv; charset=utf-8' : 'application/x-ndjson',
    );
    res.setHeader('cache-control', 'no-store');
    const disconnected = new AbortController(),
      onClose = () => disconnected.abort();
    res.once('close', onClose);
    const signal = AbortSignal.any([
      disconnected.signal,
      AbortSignal.timeout(body.session.timeoutMs),
    ]);
    try {
      await safe(() =>
        this.queries.structured(id, body.session, (context) =>
          exportRows(context, input, async (chunk) => {
            if (res.destroyed) throw AgentError.conflict('Export disconnected');
            if (!res.write(chunk)) await once(res, 'drain', { signal });
          }),
        ),
      );
      res.end();
    } catch (error) {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      throw error;
    } finally {
      res.off('close', onClose);
    }
  }
}
@Module({ imports: [QueryModule], controllers: [TablesController] })
export class TablesModule {}
