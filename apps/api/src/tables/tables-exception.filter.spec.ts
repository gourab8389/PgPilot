import { Logger, type ArgumentsHost } from '@nestjs/common';
import { TablesExceptionFilter } from './tables-exception.filter';
describe('Table metadata error hygiene', () => {
  it('does not expose SQL literals or saved filter values through error logs or responses', () => {
    const secret = 'private-default-and-filter-value';
    const response = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    const host = {
      switchToHttp: () => ({
        getRequest: () => ({ id: 'request-1' }),
        getResponse: () => response,
      }),
    } as unknown as ArgumentsHost;
    const errorLog = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    try {
      new TablesExceptionFilter().catch(new Error(`Prisma query with '${secret}'`), host);
      expect(response.status).toHaveBeenCalledWith(500);
      expect(JSON.stringify(response.json.mock.calls)).not.toContain(secret);
      expect(JSON.stringify(errorLog.mock.calls)).not.toContain(secret);
    } finally {
      errorLog.mockRestore();
    }
  });
});
