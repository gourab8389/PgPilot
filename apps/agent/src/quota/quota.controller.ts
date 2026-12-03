import { Controller, Post, Body, Param } from '@nestjs/common';
import { z } from 'zod';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { instanceIdSchema } from '../instances/schemas';
import { QuotaAgentService } from './quota.service';
@Controller('v1/instances/:id/quota')
export class QuotaAgentController {
  constructor(private readonly service: QuotaAgentService) {}
  @Post('insights') insights(@Param('id', new ZodValidationPipe(instanceIdSchema)) id: string) {
    return this.service.insights(id);
  }
  @Post('usage') usage(@Param('id', new ZodValidationPipe(instanceIdSchema)) id: string) {
    return this.service.usage(id);
  }
  @Post('free-space') freeSpace(
    @Param('id', new ZodValidationPipe(instanceIdSchema)) id: string,
    @Body(
      new ZodValidationPipe(
        z
          .object({
            schema: z.string().min(1).max(63),
            table: z.string().min(1).max(63),
            action: z.enum(['vacuum', 'truncate', 'drop']),
            confirmName: z.string().max(63).optional(),
          })
          .strict(),
      ),
    )
    input: {
      schema: string;
      table: string;
      action: 'vacuum' | 'truncate' | 'drop';
      confirmName?: string;
    },
  ) {
    return this.service.freeSpace(id, input);
  }
  @Post('enforce') enforce(
    @Param('id', new ZodValidationPipe(instanceIdSchema)) id: string,
    @Body(new ZodValidationPipe(z.object({ readOnly: z.boolean() }).strict()))
    body: { readOnly: boolean },
  ) {
    return this.service.enforce(id, body.readOnly);
  }
}
