import type {
  AgentDataApiSpec,
  AgentDataApiStatus,
  AgentTableGrants,
  GrantOperation,
} from '@pg-pilot/types';
import { AgentRequestError } from '../../src/agent/agent-client';
import type { DataApiAgent } from '../../src/dataapi/dataapi-agent';

interface FakeInstance {
  spec: AgentDataApiSpec | null;
  status: 'RUNNING' | 'IDLE_STOPPED' | 'DISABLED';
  tables: AgentTableGrants[];
  realtimeTables: string[];
  realtimeFunction: boolean;
  rolesDropped: boolean;
}

/** In-memory stand-in for the agent's Data API and Realtime endpoints. */
export class FakeDataApiAgent implements Pick<DataApiAgent, keyof DataApiAgent> {
  readonly instances = new Map<string, FakeInstance>();
  readonly calls: { op: string; id: string }[] = [];
  failNext: string | null = null;

  private get(id: string): FakeInstance {
    let found = this.instances.get(id);
    if (!found) {
      found = { spec: null, status: 'DISABLED', tables: [], realtimeTables: [], realtimeFunction: false, rolesDropped: false };
      this.instances.set(id, found);
    }
    return found;
  }
  private note(op: string, id: string) {
    this.calls.push({ op, id });
    if (this.failNext === op) {
      this.failNext = null;
      throw new Error('agent unreachable');
    }
  }

  async ensure(_url: string, id: string, spec: AgentDataApiSpec): Promise<AgentDataApiStatus> {
    this.note('ensure', id);
    const instance = this.get(id);
    instance.spec = spec;
    instance.status = 'RUNNING';
    return { status: 'RUNNING', port: 55_001, statusMessage: null };
  }
  async status(_url: string, id: string): Promise<AgentDataApiStatus> {
    this.note('status', id);
    const instance = this.get(id);
    return { status: instance.status, port: instance.status === 'RUNNING' ? 55_001 : null, statusMessage: null };
  }
  async remove(_url: string, id: string, dropRoles: boolean) {
    this.note('remove', id);
    const instance = this.get(id);
    instance.status = 'DISABLED';
    instance.spec = null;
    if (dropRoles) instance.rolesDropped = true;
    return { removed: true as const };
  }
  async reload(_url: string, id: string) {
    this.note('reload', id);
    return { reloaded: true as const };
  }
  async tables(_url: string, id: string, schemas: string[]): Promise<AgentTableGrants[]> {
    this.note('tables', id);
    return this.get(id).tables.filter((table) => schemas.includes(table.schema));
  }
  async setGrants(
    _url: string,
    id: string,
    body: { schemas: string[]; schema: string; table: string; role: 'anon' | 'authenticated'; operations: GrantOperation[] },
  ) {
    this.note('setGrants', id);
    const table = this.get(id).tables.find((t) => t.schema === body.schema && t.table === body.table);
    if (!table) throw new AgentRequestError('rejected', 'Table not found', 404);
    table[body.role] = body.operations;
    return { updated: true as const };
  }
  readonly rlsCalls: { id: string; schemas: string[]; schema: string; table: string }[] = [];
  async enableRls(_url: string, id: string, body: { schemas: string[]; schema: string; table: string }) {
    this.note('enableRls', id);
    const table = this.get(id).tables.find((t) => t.schema === body.schema && t.table === body.table);
    if (!table) throw new AgentRequestError('rejected', 'Table not found', 404);
    table.rlsEnabled = true;
    this.rlsCalls.push({ id, ...body });
    return { enabled: true as const };
  }
  async realtimeSetTables(_url: string, id: string, tables: string[]) {
    this.note('realtimeSetTables', id);
    const instance = this.get(id);
    instance.realtimeFunction = true;
    instance.realtimeTables = [...tables].sort();
    return { tables: instance.realtimeTables };
  }
  async realtimeStatus(_url: string, id: string) {
    this.note('realtimeStatus', id);
    const instance = this.get(id);
    return { tables: instance.realtimeTables, listening: instance.realtimeFunction, subscribers: 0, lastSeq: 0 };
  }
  async realtimeDisable(_url: string, id: string) {
    this.note('realtimeDisable', id);
    const instance = this.get(id);
    instance.realtimeTables = [];
    instance.realtimeFunction = false;
    return { disabled: true as const };
  }
}
