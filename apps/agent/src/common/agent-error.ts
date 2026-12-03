import { HttpStatus } from '@nestjs/common';

/**
 * An error the agent reports to the API. The message may end up in a project's status
 * message, so it must never contain passwords or other secrets.
 */
export class AgentError extends Error {
  constructor(
    readonly status: HttpStatus,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'AgentError';
  }

  static notFound(message = 'Instance not found'): AgentError {
    return new AgentError(HttpStatus.NOT_FOUND, 'not_found', message);
  }

  static conflict(message: string): AgentError {
    return new AgentError(HttpStatus.CONFLICT, 'conflict', message);
  }

  static unavailable(message: string): AgentError {
    return new AgentError(HttpStatus.SERVICE_UNAVAILABLE, 'unavailable', message);
  }

  static badRequest(message: string): AgentError {
    return new AgentError(HttpStatus.BAD_REQUEST, 'bad_request', message);
  }

  static tooManyQueries(message: string): AgentError {
    return new AgentError(HttpStatus.TOO_MANY_REQUESTS, 'too_many_queries', message);
  }

  static failed(message: string): AgentError {
    return new AgentError(HttpStatus.BAD_GATEWAY, 'provision_failed', message);
  }
}
