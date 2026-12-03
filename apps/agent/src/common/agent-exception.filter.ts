import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import type { AgentErrorBody } from '@pg-pilot/types';
import { Response } from 'express';
import { AgentError } from './agent-error';

/** Every error leaves as { error, message }. Unknown errors are logged by name and message only. */
@Catch()
export class AgentExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(AgentExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    let status = 500;
    let body: AgentErrorBody = { error: 'internal', message: 'Internal agent error' };

    if (exception instanceof AgentError) {
      status = exception.status;
      body = { error: exception.code, message: exception.message };
    } else if (exception instanceof HttpException) {
      status = exception.getStatus();
      const response = exception.getResponse();
      body =
        typeof response === 'object' && response !== null && 'error' in response
          ? (response as AgentErrorBody)
          : { error: 'http_error', message: exception.message };
    } else {
      const error = exception instanceof Error ? exception : new Error(String(exception));
      this.logger.error(`Unhandled ${error.name}`);
    }
    res.status(status).json(body);
  }
}
