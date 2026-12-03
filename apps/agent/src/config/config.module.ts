import { DynamicModule, Global, Module } from '@nestjs/common';
import { AGENT_ENV, AgentEnv } from './env';

@Global()
@Module({})
export class AgentConfigModule {
  static forRoot(env: AgentEnv): DynamicModule {
    return {
      module: AgentConfigModule,
      providers: [{ provide: AGENT_ENV, useValue: env }],
      exports: [AGENT_ENV],
    };
  }
}
