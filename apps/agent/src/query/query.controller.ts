import { Body, Controller, HttpCode, Param, Post } from '@nestjs/common';
import type {
  AgentIntrospectRequest,
  AgentIntrospectResponse,
  AgentQueryRequest,
  AgentQueryResponse,
} from '@pg-pilot/types';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { instanceIdSchema } from '../instances/schemas';
import { QueryService } from './query.service';
import {
  cancelRequestSchema,
  introspectRequestSchema,
  queryIdSchema,
  queryRequestSchema,
} from './schemas';

const idPipe = new ZodValidationPipe(instanceIdSchema);
const queryIdPipe = new ZodValidationPipe(queryIdSchema);

@Controller('v1/instances/:id')
export class QueryController {
  constructor(private readonly query: QueryService) {}

  @Post('query')
  @HttpCode(200)
  run(
    @Param('id', idPipe) id: string,
    @Body(new ZodValidationPipe(queryRequestSchema)) body: AgentQueryRequest,
  ): Promise<AgentQueryResponse> {
    return this.query.run(id, body);
  }

  @Post('query/:queryId/cancel')
  @HttpCode(200)
  cancel(
    @Param('id', idPipe) id: string,
    @Param('queryId', queryIdPipe) queryId: string,
    @Body(new ZodValidationPipe(cancelRequestSchema)) body: { role: string },
  ): Promise<{ cancelled: boolean }> {
    return this.query.cancel(id, queryId, body.role);
  }

  @Post('introspect')
  @HttpCode(200)
  introspect(
    @Param('id', idPipe) id: string,
    @Body(new ZodValidationPipe(introspectRequestSchema)) body: AgentIntrospectRequest,
  ): Promise<AgentIntrospectResponse> {
    return this.query.introspect(id, body);
  }
}
