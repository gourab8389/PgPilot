/* eslint-disable @typescript-eslint/no-explicit-any */
import { performance } from 'node:perf_hooks';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Client } from 'pg';
export interface Profile {
  [phase: string]: { calls: number; ms: number };
}
export function observeClient(
  c: Client,
  timing: Profile,
  plan: { nodes?: unknown[]; conflictNodes?: unknown[] },
) {
  const original = c.query.bind(c) as (...args: any[]) => any;
  let merges = 0;
  c.query = ((input: any, ...args: any[]) => {
    const sql = typeof input === 'string' ? input : (input?.text ?? '');
    const phase = /^COPY/i.test(sql)
      ? 'copy'
      : /^SELECT 1 FROM \(/.test(sql)
        ? 'conflictCheck'
        : /pg_input_is_valid/.test(sql)
          ? 'validation'
          : /WITH written AS|INSERT INTO "public"/.test(sql)
            ? 'merge'
            : /sha256/.test(sql)
              ? 'fingerprint'
              : /count\(\*\).*applied|sum\(bytes\)/s.test(sql)
                ? 'statistics'
                : /^COMMIT/.test(sql)
                  ? 'commit'
                  : /spernix_transfer\.(jobs|keys|applied|batches)/.test(sql)
                    ? 'journal'
                    : 'catalogAndSetup';
    if (typeof input === 'string' && input.startsWith('WITH written AS')) merges++;
    const start = performance.now();
    let ended = false;
    const end = () => {
      if (ended) return;
      ended = true;
      const t = (timing[phase] ??= { calls: 0, ms: 0 });
      t.calls++;
      t.ms += performance.now() - start;
    };
    if (
      typeof input === 'string' &&
      input.startsWith('SELECT 1 FROM (') &&
      merges >= 128 &&
      !plan.conflictNodes
    ) {
      plan.conflictNodes = [];
      return original('EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON) ' + input, ...args)
        .then((r: any) => {
          const nodes: unknown[] = [];
          const walk = (p: any) => {
            nodes.push({
              type: p['Node Type'],
              relation: p['Relation Name'],
              rows: p['Actual Rows'],
              loops: p['Actual Loops'],
              totalMs: p['Actual Total Time'],
            });
            for (const child of p.Plans ?? []) walk(child);
          };
          walk(r.rows[0]['QUERY PLAN'][0].Plan);
          plan.conflictNodes = nodes;
          writeFileSync(
            join(
              tmpdir(),
              `spernix-profile-2-conflict-plan-${process.env.PROFILE_PHASE ?? 'before'}.json`,
            ),
            JSON.stringify(nodes, null, 2),
            'utf8',
          );
          return original(input, ...args);
        })
        .finally(end);
    }
    if (typeof input === 'string' && input.startsWith('WITH written AS') && !plan.nodes) {
      plan.nodes = [];
      return original('EXPLAIN (ANALYZE,BUFFERS,WAL,FORMAT JSON) ' + input, ...args)
        .then((r: any) => {
          const nodes: any[] = [];
          const walk = (p: any) => {
            nodes.push({
              type: p['Node Type'],
              relationship: p['Parent Relationship'],
              rows: p['Actual Rows'],
              loops: p['Actual Loops'],
              totalMs: p['Actual Total Time'],
              sharedHit: p['Shared Hit Blocks'],
              sharedRead: p['Shared Read Blocks'],
              tempRead: p['Temp Read Blocks'],
              tempWritten: p['Temp Written Blocks'],
              walRecords: p['WAL Records'],
              walBytes: p['WAL Bytes'],
            });
            for (const child of p.Plans ?? []) walk(child);
          };
          walk(r.rows[0]['QUERY PLAN'][0].Plan);
          plan.nodes = nodes;
          writeFileSync(
            join(
              tmpdir(),
              `spernix-profile-2-merge-plan-${process.env.PROFILE_PHASE ?? 'before'}.json`,
            ),
            JSON.stringify(nodes, null, 2),
            'utf8',
          );
          return r;
        })
        .finally(end);
    }
    if (typeof input !== 'string' && typeof input?.handleReadyForQuery === 'function') {
      const ready = input.handleReadyForQuery.bind(input);
      input.handleReadyForQuery = (...args: unknown[]) => {
        try {
          return ready(...args);
        } finally {
          end();
        }
      };
    }
    const result = original(input, ...args);
    if (result?.then) return result.finally(end);
    if (result?.once) {
      result.once('end', end);
      result.once('finish', end);
      result.once('error', end);
    } else end();
    return result;
  }) as typeof c.query;
}
