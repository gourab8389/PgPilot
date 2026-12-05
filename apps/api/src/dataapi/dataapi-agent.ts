import { Injectable } from '@nestjs/common';
import type {
  AgentDataApiSpec,
  AgentDataApiStatus,
  AgentTableGrants,
  GrantOperation,
} from '@pg-pilot/types';
import { AGENT_TIMEOUTS_MS, AgentClient } from '../agent/agent-client';

/** Typed calls to the agent's Data API and Realtime endpoints. */
@Injectable()
export class DataApiAgent {
  constructor(private readonly agent: AgentClient) {}

  ensure(url: string, id: string, spec: AgentDataApiSpec): Promise<AgentDataApiStatus> {
    return this.agent.call(url, 'PUT', `/v1/dataapi/${id}`, spec, AGENT_TIMEOUTS_MS.ensure);
  }
  status(url: string, id: string): Promise<AgentDataApiStatus> {
    return this.agent.call(url, 'GET', `/v1/dataapi/${id}`);
  }
  remove(url: string, id: string, dropRoles: boolean): Promise<{ removed: true }> {
    return this.agent.call(url, 'DELETE', `/v1/dataapi/${id}?dropRoles=${dropRoles}`, undefined, AGENT_TIMEOUTS_MS.delete);
  }
  reload(url: string, id: string): Promise<{ reloaded: true }> {
    return this.agent.call(url, 'POST', `/v1/dataapi/${id}/reload`);
  }
  tables(url: string, id: string, schemas: string[]): Promise<AgentTableGrants[]> {
    return this.agent.call(url, 'GET', `/v1/dataapi/${id}/tables?schemas=${schemas.join(',')}`);
  }
  setGrants(
    url: string,
    id: string,
    body: { schemas: string[]; schema: string; table: string; role: 'anon' | 'authenticated'; operations: GrantOperation[] },
  ): Promise<{ updated: true }> {
    const { schema, table, ...rest } = body;
    return this.agent.call(
      url,
      'PUT',
      `/v1/dataapi/${id}/tables/${encodeURIComponent(schema)}/${encodeURIComponent(table)}/grants`,
      rest,
    );
  }
  enableRls(url: string, id: string, body: { schemas: string[]; schema: string; table: string }): Promise<{ enabled: true }> {
    return this.agent.call(
      url,
      'PUT',
      `/v1/dataapi/${id}/tables/${encodeURIComponent(body.schema)}/${encodeURIComponent(body.table)}/rls`,
      { schemas: body.schemas },
    );
  }
  realtimeSetTables(url: string, id: string, tables: string[]): Promise<{ tables: string[] }> {
    return this.agent.call(url, 'PUT', `/v1/realtime/${id}/tables`, { tables });
  }
  realtimeStatus(
    url: string,
    id: string,
  ): Promise<{ tables: string[]; listening: boolean; subscribers: number; lastSeq: number }> {
    return this.agent.call(url, 'GET', `/v1/realtime/${id}`);
  }
  realtimeDisable(url: string, id: string): Promise<{ disabled: true }> {
    return this.agent.call(url, 'DELETE', `/v1/realtime/${id}`);
  }
}
