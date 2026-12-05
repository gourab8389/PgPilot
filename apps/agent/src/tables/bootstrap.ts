import { TABLE_EDITOR, QUERY_LIMITS, type EditorBootstrap } from '@pg-pilot/types';
import type { ManagedQueryContext } from '../query/query-runner';
import { AgentError } from '../common/agent-error';
import { catalog } from './catalog';
import { page } from './rows';
/** One authorized connection/snapshot instead of serial catalog and first-page round trips. */
export async function bootstrap(context: ManagedQueryContext): Promise<EditorBootstrap> {
  const tables = await catalog(context),
    first = tables[0];
  if (!first || Buffer.byteLength(JSON.stringify(tables)) > 2 * 1024 ** 2)
    return { tables, firstPage: null };
  try {
    const result = {
      tables,
      firstPage: await page(
        context,
        { schema: first.schema, table: first.name, limit: TABLE_EDITOR.pageRows },
        first,
      ),
    };
    // The catalog is repeated inside firstPage.table. Budget the complete envelope too.
    return Buffer.byteLength(JSON.stringify(result)) > QUERY_LIMITS.maxResponseBytes
      ? { tables, firstPage: null }
      : result;
  } catch (error) {
    if (error instanceof AgentError && /byte cap/.test(error.message))
      return { tables, firstPage: null };
    throw error;
  }
}
