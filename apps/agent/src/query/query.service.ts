import { Inject, Injectable } from '@nestjs/common';
import type {
  AgentIntrospectRequest,
  AgentIntrospectResponse,
  AgentQueryRequest,
  AgentQueryResponse,
} from '@pg-pilot/types';
import { AGENT_ENV, type AgentEnv } from '../config/env';
import { InstancesService } from '../instances/instances.service';
import { introspect } from './introspect';
import { QueryLimiter } from './query-limiter';
import {
  cancelBackends,
  queryApplicationName,
  QueryRunner,
  type ManagedQueryContext,
} from './query-runner';

/**
 * Runs SQL for a project on behalf of the API. Nothing about a request (SQL, parameters,
 * credentials, results) is logged here or anywhere below.
 */
@Injectable()
export class QueryService {
  private readonly runner = new QueryRunner();
  private readonly limiter: QueryLimiter;
  private readonly introspectLimiter: QueryLimiter;

  constructor(
    private readonly instances: InstancesService,
    @Inject(AGENT_ENV) env: AgentEnv,
  ) {
    this.limiter = new QueryLimiter(env.QUERY_MAX_PER_INSTANCE, env.QUERY_MAX_GLOBAL);
    // Schema reads are light and must not be starved by (or starve) long user queries.
    this.introspectLimiter = new QueryLimiter(env.QUERY_MAX_PER_INSTANCE, env.QUERY_MAX_GLOBAL);
  }

  async run(id: string, request: AgentQueryRequest): Promise<AgentQueryResponse> {
    const target = await this.instances.queryTarget(id);
    return this.limiter.run(id, () => this.runner.run(target, request));
  }

  async structured<T>(
    id: string,
    request: Omit<AgentQueryRequest, 'sql' | 'params'>,
    work: (context: ManagedQueryContext) => Promise<T>,
    transactional = true,
  ): Promise<T> {
    const target = await this.instances.queryTarget(id);
    return this.limiter.run(id, () =>
      this.runner.withSession(target, request, work, transactional),
    );
  }

  async cancel(id: string, queryId: string, role: string): Promise<{ cancelled: boolean }> {
    const target = await this.instances.queryTarget(id);
    const count = await cancelBackends(target.admin, queryApplicationName(queryId), role);
    return { cancelled: count > 0 };
  }

  async introspect(id: string, request: AgentIntrospectRequest): Promise<AgentIntrospectResponse> {
    const target = await this.instances.queryTarget(id);
    return this.introspectLimiter.run(id, () => introspect(target, this.runner, request));
  }
}
