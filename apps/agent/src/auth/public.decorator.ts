import { SetMetadata } from '@nestjs/common';

export const IS_PUBLIC = 'spernix:agent-public';

/** Skips request signing. Only GET /health uses it. */
export const Public = () => SetMetadata(IS_PUBLIC, true);
