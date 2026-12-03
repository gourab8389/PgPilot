import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put } from '@nestjs/common';
import type { AgentCapacity, AgentInstance, AgentInstanceSpec } from '@pg-pilot/types';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { InstancesService } from './instances.service';
import { instanceIdSchema, instanceSpecSchema, rotatePasswordSchema } from './schemas';

const idPipe = new ZodValidationPipe(instanceIdSchema);
const specPipe = new ZodValidationPipe(instanceSpecSchema);
const rotatePipe = new ZodValidationPipe(rotatePasswordSchema);

@Controller('v1')
export class InstancesController {
  constructor(private readonly instances: InstancesService) {}

  @Get('capacity')
  capacity(): Promise<AgentCapacity> {
    return this.instances.capacity();
  }

  /** Create or ensure. Calling it again with the same id converges instead of duplicating. */
  @Put('instances/:id')
  ensure(
    @Param('id', idPipe) id: string,
    @Body(specPipe) spec: AgentInstanceSpec,
  ): Promise<AgentInstance> {
    return this.instances.ensure(id, spec);
  }

  @Get('instances/:id')
  status(@Param('id', idPipe) id: string): Promise<AgentInstance> {
    return this.instances.status(id);
  }

  @Post('instances/:id/stop')
  @HttpCode(200)
  stop(@Param('id', idPipe) id: string): Promise<AgentInstance> {
    return this.instances.stop(id);
  }

  @Post('instances/:id/start')
  @HttpCode(200)
  start(@Param('id', idPipe) id: string): Promise<AgentInstance> {
    return this.instances.start(id);
  }

  /** New password for the tenant role; its existing sessions are terminated. */
  @Post('instances/:id/rotate-password')
  @HttpCode(200)
  async rotatePassword(
    @Param('id', idPipe) id: string,
    @Body(rotatePipe) body: { password: string },
  ): Promise<{ rotated: true }> {
    await this.instances.rotatePassword(id, body.password);
    return { rotated: true };
  }

  /** Removes everything the instance owns. Already gone counts as success. */
  @Delete('instances/:id')
  @HttpCode(200)
  async remove(@Param('id', idPipe) id: string): Promise<AgentInstance> {
    await this.instances.remove(id);
    return { status: 'MISSING' };
  }
}
