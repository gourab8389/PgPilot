import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { HealthCheckService, PrismaHealthIndicator } from '@nestjs/terminus';
import { SkipThrottle } from '@nestjs/throttler';
import { Public } from '../auth/decorators/public.decorator';
import { PrismaService } from '../prisma/prisma.service';
import { RedisHealthIndicator } from './redis.health';

const CHECK_TIMEOUT_MS = 1500;

@Public()
@SkipThrottle()
@Controller('health')
export class HealthController {
  constructor(
    private readonly health: HealthCheckService,
    private readonly prismaHealth: PrismaHealthIndicator,
    private readonly redisHealth: RedisHealthIndicator,
    private readonly prisma: PrismaService,
  ) {}

  /** Liveness: the process is up and serving HTTP. Never touches dependencies. */
  @Get()
  liveness() {
    return { status: 'ok', service: 'spernix-api' } as const;
  }

  /** Readiness: Postgres and Redis are reachable. Responds 503 when any check fails. */
  @Get('ready')
  async readiness() {
    try {
      return await this.health.check([
        () => this.prismaHealth.pingCheck('database', this.prisma).withTimeout(CHECK_TIMEOUT_MS),
        () => this.redisHealth.pingCheck('redis', CHECK_TIMEOUT_MS),
      ]);
    } catch (error) {
      if (!(error instanceof ServiceUnavailableException)) throw error;
      // Report which dependencies are down without exposing driver error details publicly.
      const result = error.getResponse() as { error?: Record<string, unknown> };
      const down = Object.keys(result.error ?? {}).map((key) => `${key} is down`);
      throw new ServiceUnavailableException(down.length ? down : 'Service not ready');
    }
  }
}
