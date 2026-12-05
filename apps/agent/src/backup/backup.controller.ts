import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import type {
  AgentBackupRequest,
  AgentExportRequest,
  AgentOperation,
  AgentRestoreRequest,
} from '@pg-pilot/types';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { instanceIdSchema } from '../instances/schemas';
import { BackupService } from './backup.service';
import {
  backupRequestSchema,
  exportRequestSchema,
  operationIdSchema,
  restoreRequestSchema,
} from './schemas';

const idPipe = new ZodValidationPipe(instanceIdSchema);

/** Backups, restores and exports run in the background; the API polls `GET operations/:id`. */
@Controller('v1')
export class BackupController {
  constructor(private readonly backups: BackupService) {}

  @Post('instances/:id/backup')
  @HttpCode(202)
  backup(
    @Param('id', idPipe) id: string,
    @Body(new ZodValidationPipe(backupRequestSchema)) body: AgentBackupRequest,
  ): Promise<AgentOperation> {
    return this.backups.startBackup(id, body);
  }

  /** `id` is the NEW instance to fill. */
  @Post('instances/:id/restore')
  @HttpCode(202)
  restore(
    @Param('id', idPipe) id: string,
    @Body(new ZodValidationPipe(restoreRequestSchema)) body: AgentRestoreRequest,
  ): Promise<AgentOperation> {
    return this.backups.startRestore(id, body);
  }

  @Post('instances/:id/export')
  @HttpCode(202)
  export(
    @Param('id', idPipe) id: string,
    @Body(new ZodValidationPipe(exportRequestSchema)) body: AgentExportRequest,
  ): Promise<AgentOperation> {
    return this.backups.startExport(id, body);
  }

  @Get('operations/:operationId')
  operation(
    @Param('operationId', new ZodValidationPipe(operationIdSchema)) operationId: string,
  ): AgentOperation {
    return this.backups.status(operationId);
  }
}
