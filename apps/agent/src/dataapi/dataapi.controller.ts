import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Query, Res } from '@nestjs/common';
import {
  GRANT_OPERATIONS,
  GRANT_ROLES,
  REALTIME_EVENTS,
  SCHEMA_NAME_PATTERN,
  TABLE_REF_PATTERN,
  type AgentDataApiSpec,
  type AgentDataApiStatus,
  type AgentRealtimeChange,
  type AgentTableGrants,
  type GrantOperation,
} from '@pg-pilot/types';
import type { Response } from 'express';
import { z } from 'zod';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { instanceIdSchema } from '../instances/schemas';
import { RealtimeService, type VisibleRequest } from '../realtime/realtime.service';
import { DataApiService } from './dataapi.service';

const idPipe = new ZodValidationPipe(instanceIdSchema);
const schemaName = z.string().regex(SCHEMA_NAME_PATTERN);
const specSchema = z
  .object({
    exposedSchemas: z.array(schemaName).min(1).max(10),
    maxRows: z.number().int().min(1).max(10_000),
    tier: z.enum(['STARTER', 'DEDICATED']).optional(),
    internalSecret: z.string().min(32).max(200),
  })
  .strict();
const schemasQuery = z
  .object({ schemas: z.string().regex(/^[a-z_][a-z0-9_,]*$/).max(700) })
  .strict()
  .transform((value) => ({ schemas: value.schemas.split(',').filter(Boolean) }));
const grantBody = z
  .object({
    schemas: z.array(schemaName).min(1).max(10),
    role: z.enum(GRANT_ROLES),
    operations: z.array(z.enum(GRANT_OPERATIONS)).max(4),
  })
  .strict();
const rlsBody = z.object({ schemas: z.array(schemaName).min(1).max(10) }).strict();
const tableParams = z.object({ schema: schemaName, table: z.string().min(1).max(63) });
const dropQuery = z.object({ dropRoles: z.enum(['true', 'false']).default('false') });
const tablesBody = z.object({ tables: z.array(z.string().regex(TABLE_REF_PATTERN)).max(50) }).strict();
const visibleBody = z
  .object({
    role: z.enum(['anon', 'authenticated', 'service_role']),
    claims: z.record(z.string(), z.unknown()).default({}),
    op: z.enum(REALTIME_EVENTS),
    schema: schemaName,
    table: schemaName,
    pk: z.record(z.string(), z.unknown()),
  })
  .strict();

const pipe = <T>(schema: z.ZodType<T>) => new ZodValidationPipe(schema);

/** Data API (PostgREST) of an instance. All routes are HMAC signed. */
@Controller('v1/dataapi')
export class DataApiController {
  constructor(private readonly dataApi: DataApiService) {}

  @Put(':id')
  @HttpCode(200)
  ensure(
    @Param('id', idPipe) id: string,
    @Body(pipe(specSchema)) spec: AgentDataApiSpec,
  ): Promise<AgentDataApiStatus> {
    return this.dataApi.ensure(id, spec);
  }

  @Get(':id')
  status(@Param('id', idPipe) id: string): Promise<AgentDataApiStatus> {
    return this.dataApi.status(id);
  }

  @Post(':id/stop')
  @HttpCode(200)
  stop(@Param('id', idPipe) id: string): Promise<AgentDataApiStatus> {
    return this.dataApi.stop(id);
  }

  @Post(':id/start')
  @HttpCode(200)
  start(@Param('id', idPipe) id: string): Promise<AgentDataApiStatus> {
    return this.dataApi.start(id);
  }

  @Post(':id/reload')
  @HttpCode(200)
  async reload(@Param('id', idPipe) id: string): Promise<{ reloaded: true }> {
    await this.dataApi.reload(id);
    return { reloaded: true };
  }

  @Delete(':id')
  @HttpCode(200)
  async remove(
    @Param('id', idPipe) id: string,
    @Query(pipe(dropQuery)) query: { dropRoles: 'true' | 'false' },
  ): Promise<{ removed: true }> {
    await this.dataApi.remove(id, query.dropRoles === 'true');
    return { removed: true };
  }

  @Get(':id/tables')
  tables(
    @Param('id', idPipe) id: string,
    @Query(pipe(schemasQuery)) query: { schemas: string[] },
  ): Promise<AgentTableGrants[]> {
    return this.dataApi.tables(id, query.schemas);
  }

  @Put(':id/tables/:schema/:table/rls')
  @HttpCode(200)
  async enableRls(
    @Param('id', idPipe) id: string,
    @Param(pipe(tableParams)) params: { schema: string; table: string },
    @Body(pipe(rlsBody)) body: { schemas: string[] },
  ): Promise<{ enabled: true }> {
    await this.dataApi.enableRls(id, body.schemas, params.schema, params.table);
    return { enabled: true };
  }

  @Put(':id/tables/:schema/:table/grants')
  @HttpCode(200)
  async setGrants(
    @Param('id', idPipe) id: string,
    @Param(pipe(tableParams)) params: { schema: string; table: string },
    @Body(pipe(grantBody))
    body: { schemas: string[]; role: 'anon' | 'authenticated'; operations: GrantOperation[] },
  ): Promise<{ updated: true }> {
    await this.dataApi.setGrants(id, body.schemas, params.schema, params.table, body.role, body.operations);
    return { updated: true };
  }
}

/** Realtime of an instance (triggers + NOTIFY). All routes are HMAC signed. */
@Controller('v1/realtime')
export class RealtimeController {
  constructor(private readonly realtime: RealtimeService) {}

  @Put(':id/tables')
  @HttpCode(200)
  setTables(
    @Param('id', idPipe) id: string,
    @Body(pipe(tablesBody)) body: { tables: string[] },
  ): Promise<{ tables: string[] }> {
    return this.realtime.setTables(id, body.tables);
  }

  @Get(':id')
  status(@Param('id', idPipe) id: string) {
    return this.realtime.status(id);
  }

  @Delete(':id')
  @HttpCode(200)
  async disable(@Param('id', idPipe) id: string): Promise<{ disabled: true }> {
    await this.realtime.disable(id);
    return { disabled: true };
  }

  @Post(':id/visible')
  @HttpCode(200)
  visible(
    @Param('id', idPipe) id: string,
    @Body(pipe(visibleBody)) body: VisibleRequest & { op: 'INSERT' | 'UPDATE' | 'DELETE' },
  ) {
    return this.realtime.visible(id, body);
  }

  /** Server-sent events: one JSON change per message, comments as heartbeat. */
  @Get(':id/stream')
  async stream(@Param('id', idPipe) id: string, @Res() res: Response): Promise<void> {
    res.status(200).set({
      'content-type': 'text/event-stream',
      'cache-control': 'no-store',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    res.flushHeaders();
    const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    const off = await this.realtime.subscribe(id, (change: AgentRealtimeChange) => send('change', change));
    const control = this.realtime.onControl(id, (event) => send(event, {}));
    const beat = setInterval(() => res.write(': heartbeat\n\n'), 15_000);
    send('ready', {});
    res.on('close', () => {
      clearInterval(beat);
      off();
      void control.then((stop) => stop());
    });
  }
}

