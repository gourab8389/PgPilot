import type { FetchLike } from '../src/result';

export interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
  signal?: AbortSignal | null;
}

export const json = (body: unknown, init: ResponseInit = {}) =>
  new Response(body === null ? null : JSON.stringify(body), {
    ...init,
    status: init.status ?? 200,
    headers: { 'content-type': 'application/json', ...(init.headers as Record<string, string> | undefined) },
  });

/** A fetch that records requests and answers from the queue (or the last answer). */
export function mockFetch(...answers: (Response | Error | ((call: Call) => Response | Promise<Response>))[]) {
  const calls: Call[] = [];
  let index = 0;
  const fetchImpl: FetchLike = async (input, init) => {
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries((init?.headers ?? {}) as Record<string, string>)) headers[k.toLowerCase()] = v;
    const call: Call = {
      url: String(input),
      method: init?.method ?? 'GET',
      headers,
      body: init?.body === undefined ? undefined : typeof init.body === 'string' ? JSON.parse(init.body) : init.body,
      signal: init?.signal,
    };
    calls.push(call);
    const answer = answers[Math.min(index, answers.length - 1)] ?? json([]);
    index += 1;
    if (answer instanceof Error) throw answer;
    if (typeof answer === 'function') return answer(call);
    return answer.clone();
  };
  return { fetch: fetchImpl, calls };
}

export const URL_BASE = 'https://abcdefghijklmnopqrst.spernix.example.com';
export const KEY = 'eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoiYW5vbiJ9.sig';
export const REST = `${URL_BASE}/rest/v1`;

/** Query string of a recorded call, decoded into [key, value] pairs. */
export const query = (call: Call) => [...new URL(call.url).searchParams.entries()];
