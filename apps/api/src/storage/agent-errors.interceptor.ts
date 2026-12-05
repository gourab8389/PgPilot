import {
  BadGatewayException,
  BadRequestException,
  CallHandler,
  ConflictException,
  ExecutionContext,
  GatewayTimeoutException,
  HttpException,
  HttpStatus,
  Injectable,
  NestInterceptor,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { catchError, Observable, throwError } from 'rxjs';
import { AgentRequestError } from '../agent/agent-client';

/**
 * Turns a failed call to the agent into a clean HTTP error. Agent messages are secret-free by
 * contract (see AgentRequestError), so they are safe to pass on.
 */
@Injectable()
export class AgentErrorsInterceptor implements NestInterceptor {
  intercept(_context: ExecutionContext, next: CallHandler): Observable<unknown> {
    return next.handle().pipe(catchError((error) => throwError(() => map(error))));
  }
}

function map(error: unknown): unknown {
  if (!(error instanceof AgentRequestError)) return error;
  if (error.failure === 'timeout') {
    return new GatewayTimeoutException('The storage service did not answer in time');
  }
  if (error.failure === 'unreachable') {
    return new ServiceUnavailableException('The storage service is not reachable');
  }
  switch (error.status) {
    case HttpStatus.NOT_FOUND:
      return new NotFoundException(error.message);
    case HttpStatus.CONFLICT:
      return new ConflictException(error.message);
    case HttpStatus.BAD_REQUEST:
      return new BadRequestException(error.message);
    case HttpStatus.TOO_MANY_REQUESTS:
      return new HttpException(error.message, HttpStatus.TOO_MANY_REQUESTS);
    case HttpStatus.SERVICE_UNAVAILABLE:
      return new ServiceUnavailableException(error.message);
    default:
      return new BadGatewayException(error.message);
  }
}
