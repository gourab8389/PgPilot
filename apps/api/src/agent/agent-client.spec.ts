import { ConfigService } from '@nestjs/config';
import { AGENT_NONCE_HEADER, AGENT_SIGNATURE_HEADER, AGENT_TIMESTAMP_HEADER } from '@pg-pilot/types';
import { verifyAgentSignature } from '@pg-pilot/types/agent-signing';
import type { Env } from '../config/env.schema';
import { AgentClient, AgentRequestError } from './agent-client';

const SECRET = 'k'.repeat(48);
const AGENT_URL = 'http://127.0.0.1:4100';
const ID = '0199a000-0000-7000-8000-000000000001';

function client(): AgentClient {
  const config = { get: () => SECRET } as unknown as ConfigService<Env, true>;
  return new AgentClient(config);
}

/** Verifies a request the way the agent's HmacGuard does (same helper, same inputs). */
function agentVerifies(url: string, init: RequestInit, secret = SECRET) {
  const headers = init.headers as Record<string, string>;
  const { pathname, search } = new URL(url);
  return verifyAgentSignature(
    secret,
    { method: init.method!, path: pathname + search, body: (init.body as string) ?? '' },
    headers[AGENT_TIMESTAMP_HEADER],
    headers[AGENT_SIGNATURE_HEADER],
    Date.now(),
    headers[AGENT_NONCE_HEADER],
  );
}

describe('AgentClient', () => {
  const fetchMock = jest.fn();
  beforeEach(() => {
    fetchMock.mockReset();
    global.fetch = fetchMock as unknown as typeof fetch;
  });

  it('signs requests so the agent verifier accepts them', () => {
    const spec = { kind: 'SHARED_DATABASE', maxConnections: 20 };
    const put = client().signedRequest(AGENT_URL, 'PUT', `/v1/instances/${ID}`, spec);
    expect(put.url).toBe(`${AGENT_URL}/v1/instances/${ID}`);
    expect(agentVerifies(put.url, put.init)).toBe('ok');

    const get = client().signedRequest(AGENT_URL, 'GET', '/v1/capacity');
    expect(get.init.body).toBeUndefined();
    expect(agentVerifies(get.url, get.init)).toBe('ok');
  });

  it('produces signatures the verifier rejects when anything is changed', () => {
    const { url, init } = client().signedRequest(AGENT_URL, 'PUT', `/v1/instances/${ID}`, {
      maxConnections: 20,
    });
    expect(agentVerifies(url, { ...init, body: '{"maxConnections":999}' })).toBe('invalid');
    expect(agentVerifies(url, { ...init, method: 'DELETE' })).toBe('invalid');
    expect(agentVerifies(`${AGENT_URL}/v1/instances/other`, init)).toBe('invalid');
    expect(agentVerifies(url, init, 'z'.repeat(48))).toBe('invalid');
  });

  it('sends to the agent origin only, without following redirects', () => {
    const { url, init } = client().signedRequest(
      'http://agent:4100/some/base',
      'GET',
      '/v1/capacity',
    );
    expect(url).toBe('http://agent:4100/v1/capacity');
    expect(init.redirect).toBe('error');
  });

  it('returns parsed JSON on success, calling fetch once', async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ status: 'RUNNING' }), { status: 200 }),
    );
    await expect(client().getInstance(AGENT_URL, ID)).resolves.toEqual({ status: 'RUNNING' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('turns agent errors into typed errors with the agent message and no retries', async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ error: 'conflict', message: 'Role name is taken' }), {
        status: 409,
      }),
    );
    const error = await client()
      .stopInstance(AGENT_URL, ID)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AgentRequestError);
    expect(error).toMatchObject({ failure: 'rejected', status: 409, code: 'conflict' });
    expect((error as Error).message).toBe('Role name is taken');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('reports unreachable agents and timeouts', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'));
    await expect(client().capacity(AGENT_URL)).rejects.toMatchObject({ failure: 'unreachable' });

    fetchMock.mockRejectedValueOnce(
      Object.assign(new Error('timed out'), { name: 'TimeoutError' }),
    );
    await expect(client().capacity(AGENT_URL)).rejects.toMatchObject({ failure: 'timeout' });
  });
});
