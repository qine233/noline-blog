// Runtime value model for formula evaluation. Excel-like: blanks are null,
// errors are objects so they can carry their code and still short-circuit.

export type ErrorValue = { e: string };
export type CellValue = number | string | boolean | null;
export type Value = CellValue | ErrorValue;

export const ERR = {
  DIV0: '#DIV/0!',
  VALUE: '#VALUE!',
  REF: '#REF!',
  NAME: '#NAME?',
  NOT_FOUND: '#N/A',
  NUM: '#NUM!',
  CYCLE: '#CYCLE!',
  NULL: '#NULL!',
  ERROR: '#ERROR!',
} as const;

export function isError(v: unknown): v is ErrorValue {
  return typeof v === 'object' && v !== null && 'e' in (v as ErrorValue);
}

/** Unwraps the `{ rng }` wrapper an array literal produces. */
export function unwrapScalar(v: Value): Value {
  const holder = v as { rng?: Value[][] };
  if (typeof v !== 'object' || v === null || !holder?.rng) return v;
  const rows = holder.rng;
  if (rows.length === 1 && rows[0].length === 1) return rows[0][0];
  return rows[0]?.[0] ?? null;
}

export function err(code: string): ErrorValue {
  return { e: code };
}

export function isBlank(v: Value): boolean {
  return v === null || v === undefined || v === '';
}

const DATE_RE = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/;
export const EXCEL_EPOCH_MS = Date.UTC(1899, 11, 30);

/** Excel stores dates as days since 1899-12-30; text dates coerce the same way. */
export function dateSerial(input: string): number | null {
  const m = DATE_RE.exec(input.trim());
  if (!m) return null;
  const ms = Date.UTC(
    Number(m[1]),
    Number(m[2]) - 1,
    Number(m[3]),
    Number(m[4] ?? 0),
    Number(m[5] ?? 0),
    Number(m[6] ?? 0),
  );
  return (ms - EXCEL_EPOCH_MS) / 86400000;
}

export function num(v: Value): number | ErrorValue {
  if (isError(v)) return v;
  if (v === null || v === '') return 0;
  if (typeof v === 'number') return Number.isFinite(v) ? v : err(ERR.NUM);
  if (typeof v === 'boolean') return v ? 1 : 0;
  const trimmed = v.trim();
  if (!trimmed) return 0;
  const serial = dateSerial(trimmed);
  if (serial !== null) return serial;
  const n = Number(trimmed.replace(/[,\s]/g, ''));
  return Number.isNaN(n) ? err(ERR.VALUE) : n;
}

export function text(v: Value): string | ErrorValue {
  if (isError(v)) return v;
  if (v === null) return '';
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  return String(v);
}

export function bool(v: Value): boolean | ErrorValue {
  if (isError(v)) return v;
  if (typeof v === 'boolean') return v;
  if (v === null || v === '') return false;
  if (typeof v === 'number') return v !== 0;
  if (v === 'TRUE') return true;
  if (v === 'FALSE') return false;
  const n = Number(v);
  return Number.isNaN(n) ? err(ERR.VALUE) : n !== 0;
}

export function int(v: Value): number | ErrorValue {
  const n = num(v);
  if (isError(n)) return n;
  return Math.trunc(n);
}

/** Loose comparison used by =, <>, >, <, >=, <= and by criteria matching. */
export function compareValues(a: Value, b: Value): number | ErrorValue {
  if (isError(a)) return a;
  if (isError(b)) return b;
  const an = typeof a === 'number';
  const bn = typeof b === 'number';
  if (an && bn) return (a as number) - (b as number);
  if (an && b === '') return 1;
  if (bn && a === '') return -1;
  if (an || bn) {
    // Number vs text: number always sorts below text, like Excel.
    return an ? -1 : 1;
  }
  if (typeof a === 'boolean' || typeof b === 'boolean') {
    const av = bool(a);
    const bv = bool(b);
    if (isError(av) || isError(bv)) return err(ERR.VALUE);
    return (av ? 1 : 0) - (bv ? 1 : 0);
  }
  return String(a ?? '').localeCompare(String(b ?? ''));
}

const OPS: Record<string, (x: number, y: number) => number> = {
  '+': (x, y) => x + y,
  '-': (x, y) => x - y,
  '*': (x, y) => x * y,
  '/': (x, y) => x / y,
  '^': (x, y) => Math.pow(x, y),
};

export function arith(op: string, a: Value, b: Value): Value {
  if (isError(a)) return a;
  if (isError(b)) return b;
  if (op === '&') {
    const x = text(a);
    const y = text(b);
    if (isError(x)) return x;
    if (isError(y)) return y;
    return x + y;
  }
  const fn = OPS[op];
  if (!fn) return err(ERR.NAME);
  const x = num(a);
  const y = num(b);
  if (isError(x)) return x;
  if (isError(y)) return y;
  if (op === '/' && y === 0) return err(ERR.DIV0);
  if (op === '^' && x === 0 && y < 0) return err(ERR.DIV0);
  const r = fn(x, y);
  return Number.isFinite(r) ? r : err(ERR.NUM);
}

export function compare(op: string, a: Value, b: Value): Value {
  if (isError(a)) return a;
  if (isError(b)) return b;
  const c = compareValues(a, b);
  if (isError(c)) return c;
  switch (op) {
    case '=':
      return c === 0;
    case '<>':
      return c !== 0;
    case '>':
      return c > 0;
    case '<':
      return c < 0;
    case '>=':
      return c >= 0;
    case '<=':
      return c <= 0;
    default:
      return err(ERR.NAME);
  }
}
