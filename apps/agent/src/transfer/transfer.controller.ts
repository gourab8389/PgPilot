import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { z } from 'zod';
import {
  TRANSFER,
  TRANSFER_MODES,
  TRANSFER_TABLE_MODES,
  type AgentTransferRequest,
  type TransferMode,
} from '@pg-pilot/types';
import { instanceIdSchema } from '../instances/schemas';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { AgentError } from '../common/agent-error';
import { TransferAgentService } from './transfer.service';
const selection = z
  .object({
    schema: z.string().min(1).max(63),
    table: z.string().min(1).max(63),
    mode: z.enum(TRANSFER_TABLE_MODES),
    dateColumn: z.string().min(1).max(63).optional(),
    from: z.string().max(40).optional(),
    to: z.string().max(40).optional(),
  })
  .strict();
export const transferRequestSchema = z
  .object({
    sourceInstanceId: instanceIdSchema,
    targetInstanceId: instanceIdSchema,
    mode: z.enum(TRANSFER_MODES),
    tables: z.array(selection).max(TRANSFER.maxTables),
    options: z
      .object({
        conflict: z.enum(['FAIL', 'SKIP', 'UPSERT']),
        foreignKeys: z.enum(['AUTO', 'REQUIRE_EXISTING']),
        batchRows: z.number().int().min(1).max(TRANSFER.maxBatchRows),
        bytesPerSecond: z
          .number()
          .int()
          .min(1024 * 1024)
          .max(TRANSFER.maxBytesPerSecond),
      })
      .strict(),
    targetLimitBytes: z
      .number()
      .int()
      .positive()
      .max(1024 ** 4),
    cloneSchema: z.boolean(),
    maxRows: z.number().int().min(1).max(1000000).optional(),
    maxDurationMs: z.number().int().min(1000).max(TRANSFER.maxDurationMs).optional(),
  })
  .strict();
const idPipe = new ZodValidationPipe(instanceIdSchema);
@Controller('v1/instances/:id/transfer')
export class TransferAgentController {
  constructor(private readonly transfer: TransferAgentService) {}
  private request(id: string, body: AgentTransferRequest) {
    if (body.sourceInstanceId !== id)
      throw AgentError.badRequest('Source must match the instance path');
    if (body.options.bytesPerSecond > this.transfer.env.TRANSFER_BYTES_PER_SECOND)
      throw AgentError.badRequest('Transfer throttle exceeds the agent maximum');
    return body;
  }
  @Post('analyze')
  @HttpCode(200)
  async analyze(@Param('id', idPipe) id: string) {
    return {
      tables: await this.transfer.engine.analyze(id),
      defaults: {
        batchRows: this.transfer.env.TRANSFER_BATCH_ROWS,
        bytesPerSecond: this.transfer.env.TRANSFER_BYTES_PER_SECOND,
        maxDurationMs: this.transfer.env.TRANSFER_MAX_DURATION_MS,
      },
    };
  }
  @Post('dry-run')
  @HttpCode(200)
  dryRun(
    @Param('id', idPipe) id: string,
    @Body(new ZodValidationPipe(transferRequestSchema)) body: AgentTransferRequest,
  ) {
    return this.transfer.engine.dryRun(this.request(id, body));
  }
  @Post(':transferId/run')
  @HttpCode(202)
  run(
    @Param('id', idPipe) id: string,
    @Param('transferId', idPipe) transferId: string,
    @Body(new ZodValidationPipe(transferRequestSchema)) body: AgentTransferRequest,
  ) {
    return this.transfer.engine.start(transferId, this.request(id, body));
  }
  @Get(':transferId/status')
  status(@Param('id', idPipe) id: string, @Param('transferId', idPipe) transferId: string) {
    return this.transfer.engine.status(id, transferId);
  }
  @Post(':transferId/cancel')
  @HttpCode(200)
  cancel(
    @Param('id', idPipe) id: string,
    @Param('transferId', idPipe) transferId: string,
    @Body(new ZodValidationPipe(z.object({ mode: z.enum(TRANSFER_MODES).optional() }).strict()))
    body: { mode?: TransferMode },
  ) {
    return this.transfer.engine.cancel(id, transferId, body.mode);
  }
  @Post(':transferId/confirm')
  @HttpCode(202)
  confirm(
    @Param('id', idPipe) id: string,
    @Param('transferId', idPipe) transferId: string,
    @Body(new ZodValidationPipe(z.object({ backupId: instanceIdSchema }).strict()))
    body: { backupId: string },
  ) {
    return this.transfer.engine.confirm(id, transferId, body.backupId);
  }
}
