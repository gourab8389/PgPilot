import { STATUS_CODES } from 'node:http';
import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';

export interface ErrorResponseBody {
  statusCode: number;
  error: string;
  message: string | string[];
  requestId: string | null;
  timestamp: string;
}

/**
 * Turns every error into the same JSON shape. Unexpected errors are logged with their stack,
 * but the client only gets a generic message, so internals never leak in any environment.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const request = ctx.getRequest<Request>();
    const response = ctx.getResponse<Response>();

    const statusCode =
      exception instanceof HttpException ? exception.getStatus() : HttpStatus.INTERNAL_SERVER_ERROR;

    if (statusCode >= HttpStatus.INTERNAL_SERVER_ERROR) {
      this.logger.error(exception instanceof Error ? exception : String(exception));
    }

    const body: ErrorResponseBody = {
      statusCode,
      error: STATUS_CODES[statusCode] ?? 'Error',
      message: exception instanceof HttpException ? messageOf(exception) : 'Internal server error',
      requestId: request.id ? String(request.id) : null,
      timestamp: new Date().toISOString(),
    };
    response.status(statusCode).json(body);
  }
}

function messageOf(exception: HttpException): string | string[] {
  const res = exception.getResponse();
  if (typeof res === 'string') return res;
  if (typeof res === 'object' && res !== null && 'message' in res) {
    const { message } = res;
    if (typeof message === 'string') return message;
    if (Array.isArray(message)) return message.map(String);
  }
  return exception.message;
}
