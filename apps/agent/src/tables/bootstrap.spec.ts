import { QUERY_LIMITS, type EditorPage, type EditorTable } from '@pg-pilot/types';
import type { ManagedQueryContext } from '../query/query-runner';
import { AgentError } from '../common/agent-error';
import { catalog } from './catalog';
import { page } from './rows';
import { bootstrap } from './bootstrap';
jest.mock('./catalog', () => ({ catalog: jest.fn() }));
jest.mock('./rows', () => ({ page: jest.fn() }));
describe('first-page bootstrap response budget', () => {
  const context = {} as ManagedQueryContext;
  const table = {
    schema: 'public',
    name: 'events',
    columns: [{ name: 'payload', comment: 'c'.repeat(8192) }],
  } as unknown as EditorTable;
  beforeEach(() => {
    jest.resetAllMocks();
    jest.mocked(catalog).mockResolvedValue([table]);
  });
  it('falls back when a separately valid page plus its catalog exceeds the response envelope', async () => {
    const result = {
      table,
      rows: [
        {
          values: { payload: 'x'.repeat(QUERY_LIMITS.maxResponseBytes - 10000) },
          key: { id: '1' },
          version: 'v',
          clipped: [],
        },
      ],
      nextCursor: null,
    } as unknown as EditorPage;
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(QUERY_LIMITS.maxResponseBytes);
    expect(
      Buffer.byteLength(JSON.stringify({ tables: [table], firstPage: result })),
    ).toBeGreaterThan(QUERY_LIMITS.maxResponseBytes);
    jest.mocked(page).mockResolvedValue(result);
    expect(await bootstrap(context)).toEqual({ tables: [table], firstPage: null });
  });
  it('returns the authorized catalog when the ordinary page byte cap is reached', async () => {
    jest
      .mocked(page)
      .mockRejectedValue(AgentError.badRequest('Editor result exceeds the byte cap'));
    expect(await bootstrap(context)).toEqual({ tables: [table], firstPage: null });
  });
});
