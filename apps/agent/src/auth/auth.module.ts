import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { HmacGuard } from './hmac.guard';
import { ReplayCache } from './replay-cache';

@Module({
  providers: [ReplayCache, { provide: APP_GUARD, useClass: HmacGuard }],
})
export class AuthModule {}
