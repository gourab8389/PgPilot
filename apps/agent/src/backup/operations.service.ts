import { Injectable } from '@nestjs/common';
import { AgentError } from '../common/agent-error';

export type OperationKind = 'backup' | 'restore' | 'export';

export interface Operation {
  id: string;
  kind: OperationKind;
  instanceId: string;
  status: 'running' | 'completed' | 'failed';
  /** A short human message, never data or credentials. */
  progress: string;
  sizeBytes?: number;
  checksumSha256?: string;
  encryptionKeyId?: string;
  error?: string;
  /** Machine readable reason, for example "integrity". */
  errorCode?: string;
  startedAt: number;
  finishedAt?: number;
}

const KEEP_FINISHED_MS = 60 * 60_000;

/**
 * Long operations run in the background. The API polls their state. It lives in memory: an
 * agent restart loses it, and the API then reports the operation as failed.
 */
@Injectable()
export class OperationsService {
  private readonly operations = new Map<string, Operation>();

  /** One backup or export per instance, `perNode` at a time across the agent. */
  begin(
    id: string,
    kind: OperationKind,
    instanceId: string,
    perNode: number,
    exclusive = true,
  ): Operation {
    this.prune();
    const running = [...this.operations.values()].filter((op) => op.status === 'running');
    if (this.operations.get(id)?.status === 'running') {
      throw AgentError.conflict('This operation is already running');
    }
    if (exclusive && running.some((op) => op.instanceId === instanceId)) {
      throw AgentError.tooManyQueries('This database already has a backup or export running');
    }
    if (running.length >= perNode) {
      throw AgentError.tooManyQueries(
        'The database host is busy with other backups. Try again later.',
      );
    }
    const operation: Operation = {
      id,
      kind,
      instanceId,
      status: 'running',
      progress: 'Starting',
      startedAt: Date.now(),
    };
    this.operations.set(id, operation);
    return operation;
  }

  get(id: string): Operation | undefined {
    return this.operations.get(id);
  }

  progress(id: string, message: string): void {
    const operation = this.operations.get(id);
    if (operation?.status === 'running') operation.progress = message;
  }

  complete(id: string, result: Partial<Operation>): void {
    const operation = this.operations.get(id);
    if (!operation) return;
    Object.assign(operation, result, {
      status: 'completed' as const,
      progress: 'Done',
      finishedAt: Date.now(),
    });
  }

  fail(id: string, error: string, errorCode?: string): void {
    const operation = this.operations.get(id);
    if (!operation) return;
    Object.assign(operation, {
      status: 'failed' as const,
      error,
      errorCode,
      finishedAt: Date.now(),
    });
  }

  private prune(): void {
    const cutoff = Date.now() - KEEP_FINISHED_MS;
    for (const [id, operation] of this.operations) {
      if (operation.finishedAt && operation.finishedAt < cutoff) this.operations.delete(id);
    }
  }
}
