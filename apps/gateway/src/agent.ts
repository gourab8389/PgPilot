import type { AgentDataApiStatus } from '@pg-pilot/types';
import { signAgentRequest } from '@pg-pilot/types/agent-signing';

export class AgentError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Signed calls to the agent (the only component that talks to Docker and the databases). */
export class AgentClient {
  constructor(private readonly secret: string) {}

  signed(baseUrl: string, method: string, path: string, body?: unknown): { url: string; init: RequestInit } {
    const payload = body === undefined ? '' : JSON.stringify(body);
    const headers: Record<string, string> = {
      accept: 'application/json',
      ...signAgentRequest(this.secret, { method, path, body: payload }),
    };
    if (payload) headers['content-type'] = 'application/json';
    return {
      url: new URL(path, new URL(baseUrl).origin).toString(),
      init: { method, headers, body: payload || undefined, redirect: 'error' },
    };
  }

  async call<T>(baseUrl: string, method: string, path: string, body?: unknown, timeoutMs = 30_000): Promise<T> {
    const { url, init } = this.signed(baseUrl, method, path, body);
    let response: Response;
    try {
      response = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    } catch {
      throw new AgentError(503, 'The database host is not reachable');
    }
    const text = await response.text();
    if (!response.ok) throw new AgentError(response.status, 'The database host refused the request');
    return JSON.parse(text) as T;
  }

  dataApiStatus(baseUrl: string, instanceId: string) {
    return this.call<AgentDataApiStatus>(baseUrl, 'GET', `/v1/dataapi/${instanceId}`);
  }
  dataApiStart(baseUrl: string, instanceId: string) {
    return this.call<AgentDataApiStatus>(baseUrl, 'POST', `/v1/dataapi/${instanceId}/start`, undefined, 40_000);
  }
  dataApiStop(baseUrl: string, instanceId: string) {
    return this.call<AgentDataApiStatus>(baseUrl, 'POST', `/v1/dataapi/${instanceId}/stop`);
  }
  visible(
    baseUrl: string,
    instanceId: string,
    body: {
      role: string;
      claims: Record<string, unknown>;
      op: string;
      schema: string;
      table: string;
      pk: Record<string, unknown>;
    },
  ) {
    return this.call<{ visible: boolean; row: Record<string, unknown> | null; truncated: boolean }>(
      baseUrl,
      'POST',
      `/v1/realtime/${instanceId}/visible`,
      body,
      10_000,
    );
  }
}
