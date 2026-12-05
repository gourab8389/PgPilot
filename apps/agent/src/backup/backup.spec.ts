import { PassThrough, Writable } from 'node:stream';
import { AgentError } from '../common/agent-error';
import { sanitizeToolError } from './backup.service';
import { demuxDockerStream } from './demux';
import { OperationsService } from './operations.service';

const frame = (type: 1 | 2, text: string) => {
  const body = Buffer.from(text);
  const head = Buffer.alloc(8);
  head.writeUInt8(type, 0);
  head.writeUInt32BE(body.length, 4);
  return Buffer.concat([head, body]);
};

describe('demuxDockerStream', () => {
  it('splits stdout and stderr, whatever the chunk boundaries', () => {
    const source = new PassThrough();
    const out: Buffer[] = [];
    const err: string[] = [];
    const sink = new Writable({
      write(chunk: Buffer, _enc, cb) {
        out.push(chunk);
        cb();
      },
    });
    demuxDockerStream(source, sink, (chunk) => err.push(chunk.toString()));
    const all = Buffer.concat([frame(1, 'hello '), frame(2, 'warn'), frame(1, 'world')]);
    for (let i = 0; i < all.length; i += 3) source.write(all.subarray(i, i + 3));
    source.end();
    expect(Buffer.concat(out).toString()).toBe('hello world');
    expect(err.join('')).toBe('warn');
  });

  it('leaves ending stdout to the caller', () => {
    const source = new PassThrough();
    const sink = new PassThrough();
    demuxDockerStream(source, sink, () => undefined);
    source.end(frame(1, 'x'));
    expect(sink.writableEnded).toBe(false);
  });
});

describe('sanitizeToolError', () => {
  it('keeps the first useful lines and drops anything that can hold row data', () => {
    const text = [
      'pg_restore: error: could not execute query: ERROR:  duplicate key value violates unique constraint "t_pkey"',
      'DETAIL:  Key (email)=(secret@example.com) already exists.',
      'CONTEXT:  COPY t, line 3: "secret@example.com"',
      'Command was: COPY public.t (email) FROM stdin;',
    ].join('\n');
    const clean = sanitizeToolError(text, 'pg_restore');
    expect(clean).toContain('duplicate key');
    expect(clean).not.toContain('secret@example.com');
    expect(sanitizeToolError('', 'pg_dump')).toBe('pg_dump failed');
  });
});

describe('OperationsService', () => {
  it('allows one operation per instance and a limited number per node', () => {
    const ops = new OperationsService();
    ops.begin('a', 'backup', 'i1', 2);
    expect(() => ops.begin('b', 'export', 'i1', 2)).toThrow(AgentError);
    ops.begin('c', 'backup', 'i2', 2);
    expect(() => ops.begin('d', 'backup', 'i3', 2)).toThrow(/busy/);
    ops.complete('a', { sizeBytes: 5 });
    expect(ops.get('a')).toMatchObject({ status: 'completed', sizeBytes: 5 });
    ops.begin('e', 'backup', 'i1', 2); // a slot freed up
    ops.fail('e', 'nope', 'integrity');
    expect(ops.get('e')).toMatchObject({ status: 'failed', errorCode: 'integrity' });
  });
});
