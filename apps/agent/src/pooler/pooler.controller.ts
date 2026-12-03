import { Body, Controller, Get, Put } from '@nestjs/common';
import type { PoolerRoute, PoolerState } from '@pg-pilot/types';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { poolerRoutesSchema } from './pooler-config';
import { PoolerService } from './pooler.service';

@Controller('v1/pooler')
export class PoolerController {
  constructor(private readonly pooler: PoolerService) {}

  /** Full desired route list. Idempotent: unchanged routes write nothing and reload nothing. */
  @Put('routes')
  apply(
    @Body(new ZodValidationPipe(poolerRoutesSchema)) body: { routes: PoolerRoute[] },
  ): Promise<{ routesHash: string; changed: boolean }> {
    return this.pooler.apply(body.routes);
  }

  /** Applied routes hash, container status and route count. Never verifiers. */
  @Get('state')
  state(): Promise<PoolerState> {
    return this.pooler.state();
  }
}
