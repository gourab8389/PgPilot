import { AgentError } from '../common/agent-error';

/**
 * Caps running queries per instance and across the agent. A slot is taken before a connection
 * is opened and always given back, so a burst gets a clear 429 instead of piling onto Postgres.
 */
export class QueryLimiter {
  private readonly perInstance = new Map<string, number>();
  private total = 0;

  constructor(
    private readonly maxPerInstance: number,
    private readonly maxGlobal: number,
  ) {}

  async run<T>(instanceId: string, work: () => Promise<T>): Promise<T> {
    const running = this.perInstance.get(instanceId) ?? 0;
    if (running >= this.maxPerInstance) {
      throw AgentError.tooManyQueries(
        `This project already has ${this.maxPerInstance} queries running. Wait for one to finish or cancel it.`,
      );
    }
    if (this.total >= this.maxGlobal) {
      throw AgentError.tooManyQueries('The database host is busy. Try again in a moment.');
    }
    this.perInstance.set(instanceId, running + 1);
    this.total++;
    try {
      return await work();
    } finally {
      const left = (this.perInstance.get(instanceId) ?? 1) - 1;
      if (left <= 0) this.perInstance.delete(instanceId);
      else this.perInstance.set(instanceId, left);
      this.total--;
    }
  }

  get running(): number {
    return this.total;
  }
}
