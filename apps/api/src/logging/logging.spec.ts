import { logRequest, logResponse } from './logging.module';

describe('safe HTTP log serializers', () => {
  it('redacts signed download tokens embedded in route paths', () => {
    expect(logRequest({ method: 'GET', url: '/v1/downloads/private-token' }).path).toBe('/v1/downloads/[redacted]');
  });
  it('keeps request correlation and the path without token-bearing query strings', () => {
    expect(
      logRequest({
        id: 'request-123',
        method: 'GET',
        url: '/v1/downloads?token=private-token&row=private-row',
      }),
    ).toEqual({ id: 'request-123', method: 'GET', path: '/v1/downloads' });
  });

  it('omits headers, parsed query/params and bodies rather than recursively logging them', () => {
    const request = {
      id: 'r',
      method: 'POST',
      url: '/v1/query',
      headers: { apikey: 'private-key', authorization: 'Bearer private-token' },
      query: { token: 'private-token' },
      params: { key: 'private-key' },
      body: { row: 'private-row' },
    };
    const text = JSON.stringify(logRequest(request));
    expect(text).not.toContain('private-');
    expect(text).not.toContain('headers');
    expect(text).not.toContain('body');
  });

  it('keeps only response status, dropping signed URLs in headers', () => {
    const response = {
      statusCode: 302,
      headers: { location: '/download?token=private-token' },
      body: { row: 'private-row' },
    };
    expect(logResponse(response)).toEqual({ statusCode: 302 });
  });
});
