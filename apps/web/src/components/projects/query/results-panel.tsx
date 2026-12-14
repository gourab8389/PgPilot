'use client';

import type { QueryStatementResult } from '@pg-pilot/types';
import { useEffect, useState } from 'react';
import {
  AlertCircle,
  Download,
  IconAlertTriangle,
  IconFileExport,
  Loader2,
} from '@/components/icons';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { downloadText, formatCount, formatDuration, toCsv, toJson } from '@/lib/query/format';
import { ResultGrid } from './result-grid';
import { lineColumn, type RunView } from './types';

function useElapsed(startedAt: number | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (startedAt === null) return;
    const timer = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(timer);
  }, [startedAt]);
  return startedAt === null ? 0 : Math.max(0, now - startedAt);
}

export function RunningLabel({ startedAt }: { startedAt: number }) {
  const elapsed = useElapsed(startedAt);
  return <span className="tabular-nums">{formatDuration(elapsed)}</span>;
}

/** Results of the last run: one sub-tab per statement, plus Messages. */
export function ResultsPanel({
  run,
  limit,
  onGoToError,
}: {
  run: RunView | undefined;
  limit: number;
  onGoToError: (offset: number) => void;
}) {
  if (!run) {
    return (
      <div className="text-muted-foreground flex h-full items-center justify-center p-6 text-center text-sm">
        Run a query to see results here. Press Ctrl/⌘ + Enter.
      </div>
    );
  }
  if (run.status === 'running') {
    return (
      <div
        role="status"
        className="text-muted-foreground flex h-full items-center justify-center gap-2 p-6 text-sm"
      >
        <Loader2 className="size-4 animate-spin" aria-hidden="true" />
        Running… <RunningLabel startedAt={run.startedAt} />
      </div>
    );
  }
  if (run.status === 'failed' || !run.response) {
    return (
      <div className="p-3">
        <Alert variant="destructive">
          <AlertCircle aria-hidden="true" />
          <AlertTitle>The query could not run</AlertTitle>
          <AlertDescription>{run.failure}</AlertDescription>
        </Alert>
      </div>
    );
  }

  // Keyed by query id: every new result starts on its first tab (or Messages after an error).
  return (
    <ResultsBody
      key={run.queryId}
      run={run}
      response={run.response}
      limit={limit}
      onGoToError={onGoToError}
    />
  );
}

function ResultsBody({
  run,
  response,
  limit,
  onGoToError,
}: {
  run: RunView;
  response: NonNullable<RunView['response']>;
  limit: number;
  onGoToError: (offset: number) => void;
}) {
  const [active, setActive] = useState(response.error ? 'messages' : 'result-0');
  const { error } = response;
  const statements = response.statements;
  const position = error?.position ?? null;
  const where = position ? lineColumn(run.executedSql, position) : null;
  const statusText =
    response.status === 'cancelled'
      ? 'Query cancelled'
      : response.status === 'timeout'
        ? 'Query timed out'
        : 'Query failed';

  return (
    <div className="flex h-full min-h-0 flex-col">
      {error && (
        <Alert variant="destructive" className="m-2 mb-0 shrink-0">
          <AlertCircle aria-hidden="true" />
          <AlertTitle>
            {statusText}
            {error.statementIndex > 0 ? ` · statement ${error.statementIndex + 1}` : ''}
          </AlertTitle>
          <AlertDescription>
            <p className="font-mono text-xs break-words">{error.message}</p>
            {error.detail && <p className="font-mono text-xs break-words">{error.detail}</p>}
            {error.hint && <p className="text-xs">Hint: {error.hint}</p>}
            {where && position && (
              <Button
                variant="link"
                size="sm"
                className="h-auto p-0 text-xs"
                onClick={() => onGoToError(run.selectionOffset + position - 1)}
              >
                Line {where.line}, column {where.column}: go to error
              </Button>
            )}
          </AlertDescription>
        </Alert>
      )}
      {response.truncated && (
        <Alert className="m-2 mb-0 shrink-0">
          <IconAlertTriangle aria-hidden="true" />
          <AlertTitle>Result truncated</AlertTitle>
          <AlertDescription>
            Only the first {formatCount(limit)} rows (or 5 MB) are shown. Raise the limit or narrow
            the query with WHERE or LIMIT. Exports contain just the loaded rows.
          </AlertDescription>
        </Alert>
      )}

      <Tabs value={active} onValueChange={setActive} className="min-h-0 flex-1 gap-0 pt-2">
        <div className="flex shrink-0 items-center gap-2 px-2">
          <TabsList className="h-8 max-w-full overflow-x-auto">
            {statements.map((statement) => (
              <TabsTrigger key={statement.index} value={`result-${statement.index}`}>
                {statements.length > 1 ? `Result ${statement.index + 1}` : 'Result'}
                <span className="text-muted-foreground ml-1 text-xs">
                  {statement.columns.length > 0
                    ? formatCount(statement.rows.length)
                    : (statement.command ?? '')}
                </span>
              </TabsTrigger>
            ))}
            <TabsTrigger value="messages">Messages</TabsTrigger>
          </TabsList>
          <span className="text-muted-foreground ml-auto text-xs tabular-nums">
            {formatDuration(response.durationMs)}
          </span>
        </div>

        {statements.map((statement) => (
          <TabsContent
            key={statement.index}
            value={`result-${statement.index}`}
            className="flex min-h-0 flex-1 flex-col"
          >
            <StatementResult statement={statement} />
          </TabsContent>
        ))}
        <TabsContent value="messages" className="min-h-0 flex-1 overflow-auto p-3">
          <Messages run={run} />
        </TabsContent>
      </Tabs>
    </div>
  );
}

function StatementResult({ statement }: { statement: QueryStatementResult }) {
  if (statement.columns.length === 0) {
    return (
      <div className="text-muted-foreground p-4 text-sm">
        <span className="text-foreground font-medium">{statement.command ?? 'OK'}</span>
        {statement.rowCount !== null && <> · {formatCount(statement.rowCount)} rows affected</>}
        {' · '}
        {formatDuration(statement.durationMs)}
      </div>
    );
  }
  return (
    <>
      <div className="flex shrink-0 items-center gap-2 px-2 py-1.5">
        <span className="text-muted-foreground text-xs">
          {formatCount(statement.rows.length)}
          {statement.truncated ? '+' : ''} rows · {formatDuration(statement.durationMs)}
        </span>
        <div className="ml-auto flex gap-1">
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              downloadText(
                `results-${statement.index + 1}.csv`,
                toCsv(statement.columns, statement.rows),
                'text/csv;charset=utf-8',
              )
            }
          >
            <Download aria-hidden="true" />
            CSV
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              downloadText(
                `results-${statement.index + 1}.json`,
                toJson(statement.columns, statement.rows),
                'application/json',
              )
            }
          >
            <IconFileExport aria-hidden="true" />
            JSON
          </Button>
        </div>
      </div>
      <div className="min-h-0 flex-1 border-t">
        <ResultGrid
          columns={statement.columns}
          rows={statement.rows}
          label={`Result ${statement.index + 1}`}
        />
      </div>
    </>
  );
}

function Messages({ run }: { run: RunView }) {
  const response = run.response!;
  return (
    <ul className="flex flex-col gap-1.5 font-mono text-xs" aria-label="Messages">
      {response.statements.map((statement) => (
        <li key={statement.index}>
          <span className="text-muted-foreground">Statement {statement.index + 1}: </span>
          {statement.command ?? 'OK'}
          {statement.rowCount !== null && ` ${formatCount(statement.rowCount)}`} ·{' '}
          {formatDuration(statement.durationMs)}
        </li>
      ))}
      {response.notices.map((notice, index) => (
        <li key={`n${index}`}>
          <span className="text-muted-foreground">{notice.severity}: </span>
          {notice.message}
        </li>
      ))}
      {response.error && (
        <li className="text-destructive">
          ERROR{response.error.code ? ` ${response.error.code}` : ''}: {response.error.message}
        </li>
      )}
      <li className="text-muted-foreground">
        Total {formatDuration(response.durationMs)} ·{' '}
        {run.mode === 'read' ? 'read-only' : 'read-write'} transaction
        {run.mode === 'write' && response.status === 'ok' ? ' committed' : ' rolled back'}
      </li>
    </ul>
  );
}
