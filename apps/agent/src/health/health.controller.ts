import { Controller, Get } from '@nestjs/common';
import { Public } from '../auth/public.decorator';

/** Unauthenticated liveness check. Deliberately says nothing about Docker or instances. */
@Controller('health')
export class HealthController {
  @Public()
  @Get()
  check() {
    return { status: 'ok' } as const;
  }
}
