import { QUERY_LIMITS } from '@pg-pilot/types';

export interface TypeInfo {
  name: string;
  /** Element type for arrays. */
  elem?: number;
}

/** Built-in types: their OIDs are the same in every Postgres database. */
export const BUILTIN_TYPES: ReadonlyMap<number, TypeInfo> = new Map<number, TypeInfo>([
  [16, { name: 'boolean' }],
  [17, { name: 'bytea' }],
  [18, { name: '"char"' }],
  [19, { name: 'name' }],
  [20, { name: 'bigint' }],
  [21, { name: 'smallint' }],
  [23, { name: 'integer' }],
  [25, { name: 'text' }],
  [26, { name: 'oid' }],
  [114, { name: 'json' }],
  [142, { name: 'xml' }],
  [700, { name: 'real' }],
  [701, { name: 'double precision' }],
  [790, { name: 'money' }],
  [869, { name: 'inet' }],
  [650, { name: 'cidr' }],
  [829, { name: 'macaddr' }],
  [1042, { name: 'character' }],
  [1043, { name: 'character varying' }],
  [1082, { name: 'date' }],
  [1083, { name: 'time without time zone' }],
  [1114, { name: 'timestamp without time zone' }],
  [1184, { name: 'timestamp with time zone' }],
  [1186, { name: 'interval' }],
  [1266, { name: 'time with time zone' }],
  [1560, { name: 'bit' }],
  [1562, { name: 'bit varying' }],
  [1700, { name: 'numeric' }],
  [2950, { name: 'uuid' }],
  [3802, { name: 'jsonb' }],
  [3904, { name: 'int4range' }],
  [3910, { name: 'tsrange' }],
  [3926, { name: 'int8range' }],
  [1007, { name: 'integer[]', elem: 23 }],
  [1016, { name: 'bigint[]', elem: 20 }],
  [1005, { name: 'smallint[]', elem: 21 }],
  [1009, { name: 'text[]', elem: 25 }],
  [1015, { name: 'character varying[]', elem: 1043 }],
  [1000, { name: 'boolean[]', elem: 16 }],
  [1021, { name: 'real[]', elem: 700 }],
  [1022, { name: 'double precision[]', elem: 701 }],
  [1231, { name: 'numeric[]', elem: 1700 }],
  [1115, { name: 'timestamp without time zone[]', elem: 1114 }],
  [1185, { name: 'timestamp with time zone[]', elem: 1184 }],
  [1182, { name: 'date[]', elem: 1082 }],
  [2951, { name: 'uuid[]', elem: 2950 }],
  [199, { name: 'json[]', elem: 114 }],
  [3807, { name: 'jsonb[]', elem: 3802 }],
  [1001, { name: 'bytea[]', elem: 17 }],
  [1028, { name: 'oid[]', elem: 26 }],
]);

export type TypeLookup = (oid: number) => TypeInfo | undefined;

const NUMBER_TYPES = new Set([21, 23, 26, 28, 700, 701]);

/** Raw text from Postgres to a value that is safe to put in JSON. */
export function convertValue(raw: string | null, oid: number, lookup: TypeLookup): unknown {
  if (raw === null) return null;
  const info = lookup(oid);
  if (info?.elem !== undefined) return convertArray(raw, info.elem, lookup);
  return convertScalar(raw, oid);
}

function convertScalar(raw: string, oid: number): unknown {
  if (oid === 16) return raw === 't';
  if (NUMBER_TYPES.has(oid)) {
    const value = Number(raw);
    return Number.isFinite(value) ? value : raw; // NaN and Infinity stay text
  }
  if (oid === 114 || oid === 3802) {
    try {
      return JSON.parse(raw) as unknown;
    } catch {
      return raw;
    }
  }
  if (oid === 17) return capBytea(raw);
  return raw; // bigint, numeric, dates, uuid, enums and the rest stay exact text
}

/** bytea arrives as "\x" plus hex. Large values are cut off and say how big they were. */
export function capBytea(hex: string): string {
  const max = 2 + QUERY_LIMITS.maxByteaBytes * 2;
  if (!hex.startsWith('\\x') || hex.length <= max) return hex;
  const total = (hex.length - 2) / 2;
  return `${hex.slice(0, max)}... (${total} bytes, showing ${QUERY_LIMITS.maxByteaBytes})`;
}

/** Parses a Postgres array literal such as {1,2,{3,NULL}} or {"a b","c\"d"}. */
function convertArray(raw: string, elem: number, lookup: TypeLookup): unknown {
  // Arrays with explicit bounds look like [0:2]={1,2,3}.
  const body = raw.startsWith('[') ? raw.slice(raw.indexOf('=') + 1) : raw;
  let i = 0;

  const parse = (): unknown[] => {
    const out: unknown[] = [];
    i++; // {
    while (i < body.length && body[i] !== '}') {
      if (body[i] === ',') {
        i++;
      } else if (body[i] === '{') {
        out.push(parse());
      } else if (body[i] === '"') {
        i++;
        let text = '';
        while (i < body.length && body[i] !== '"') {
          if (body[i] === '\\') i++;
          text += body[i] ?? '';
          i++;
        }
        i++;
        out.push(convertValue(text, elem, lookup));
      } else {
        let end = i;
        while (end < body.length && body[end] !== ',' && body[end] !== '}') end++;
        const text = body.slice(i, end);
        out.push(text === 'NULL' ? null : convertValue(text, elem, lookup));
        i = end;
      }
    }
    i++; // }
    return out;
  };

  try {
    return body.startsWith('{') ? parse() : raw;
  } catch {
    return raw;
  }
}
