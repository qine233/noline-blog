import { bool, compare, err, isError, isBlank, num, text, ERR, type ErrorValue, type Value } from './types.js';
import { refText } from '../a1.js';
import { formatValue, fromSerial, parseDateSerial, toSerial } from '../format.js';
import type { Node } from './parse.js';

export type Arg = Value | Value[][];

export interface FunctionCtx {
  cell(tabId: string, r: number, c: number): Value;
  currentTabId(): string;
  now(): Date;
  eval(node: Node, tabId: string, r: number, c: number): Value;
}

export type Fn = (args: Arg[], ctx: FunctionCtx) => Value;

const isMatrix = (a: Arg): a is Value[][] => Array.isArray(a);

function* each(args: Arg[]): Generator<Value> {
  for (const a of args) {
    if (isMatrix(a)) {
      for (const row of a) yield* row;
    } else {
      yield a as Value;
    }
  }
}

function wrap(v: Value, fn: (n: number) => number): Value {
  return isError(v) ? v : fn(v as number);
}

function nums(args: Arg[]): number[] | ErrorValue {
  const out: number[] = [];
  for (const v of each(args)) {
    if (isError(v)) return v;
    if (v === null || v === '') continue;
    if (typeof v === 'string' && !isMatrix(v) && v.trim() !== '' && Number.isNaN(Number(v))) continue;
    const n = num(v);
    if (isError(n)) continue;
    out.push(n);
  }
  return out;
}

/** Scalar coercion: a single-cell range behaves like the cell itself. */
function scalar(arg: Arg | undefined): Value {
  if (arg === undefined) return null;
  if (isMatrix(arg)) return arg[0]?.[0] ?? null;
  return arg;
}

function n1(arg: Arg | undefined, fallback = 0): number | ErrorValue {
  const v = scalar(arg);
  if (v === null || v === '') return fallback;
  return num(v);
}

function s1(arg: Arg | undefined): string | ErrorValue {
  const v = scalar(arg);
  if (isError(v)) return v;
  return text(v);
}

function matrixOf(a: Arg | undefined): Value[][] {
  if (a === undefined) return [];
  if (isMatrix(a)) return a;
  return [[a as Value]];
}

const WILDCARD = /[*?]/;

function wildcardToRe(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`, 'i');
}

/** Turns ">100", "*apple*", "" or a plain value into a predicate. */
function numericOrNull(v: Value | undefined): number | null {
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && v.trim() !== '' && !Number.isNaN(Number(v))) return Number(v);
  return null;
}

function criteriaFn(spec: Arg): (v: Value) => boolean | ErrorValue {
  const raw = typeof scalar(spec) === 'string' ? String(scalar(spec)).trim() : scalar(spec);
  const str = typeof raw === 'string' ? raw : '';
  const m = /^(>=|<=|<>|>|<|=)?\s*([\s\S]*)$/.exec(str);
  const op = m?.[1] ?? '';
  const rest = (m?.[2] ?? str).trim();
  const target: Value = rest === '' ? '' : Number.isNaN(Number(rest)) ? rest : Number(rest);

  if (op === '<>') {
    return (v) => (target === '' ? !isBlank(v) : asTest(compare('<>', v, target)));
  }
  if (!op) {
    if (typeof target === 'string' && WILDCARD.test(target)) {
      const re = wildcardToRe(target);
      return (v) => re.test(String(v ?? ''));
    }
    if (target === '') return (v) => isBlank(v);
    if (typeof target === 'string') {
      // Text criteria match case-insensitively.
      return (v) => (typeof v === 'string' || typeof v === 'number' ? String(v).toLowerCase() === target.toLowerCase() : false);
    }
    return (v) => asTest(compare('=', v, target));
  }
  return (v) => {
    // A numeric criterion only matches numbers, the way COUNTIF/SUMIF behave.
    const n = numericOrNull(v);
    if (typeof target === 'number') return n === null ? false : asTest(compare(op, n, target));
    if (n !== null) return asTest(compare(op, v, target));
    if (typeof v !== 'string' || v === '') return false;
    return asTest(compare(op, v, target));
  };
}

function pairs(args: Arg[], from: number): { range: Value[][]; test: (v: Value) => boolean | ErrorValue }[] {
  const out: { range: Value[][]; test: (v: Value) => boolean | ErrorValue }[] = [];
  for (let i = from; i + 1 < args.length; i += 2) {
    out.push({ range: matrixOf(args[i]), test: criteriaFn(args[i + 1]) });
  }
  return out;
}

function countWhere(args: Arg[], pick: (v: Value) => number | ErrorValue): number | ErrorValue {
  let total = 0;
  for (const a of args) {
    for (const v of isMatrix(a) ? a.flat() : [a as Value]) {
      const n = pick(v);
      if (isError(n)) return n;
      total += n as number;
    }
  }
  return total;
}

function varianceOf(list: number[] | ErrorValue, ddof: number, asVariance = false): Value {
  if (isError(list)) return list;
  if (list.length <= ddof) return err(ERR.DIV0);
  const mean = list.reduce((x, y) => x + y, 0) / list.length;
  const ss = list.reduce((s, n) => s + (n - mean) ** 2, 0);
  const v = ss / (list.length - ddof);
  return asVariance ? v : Math.sqrt(v);
}

function matchValue(v: Value, spec: Arg): boolean | ErrorValue {
  const raw = scalar(spec);
  if (isError(raw)) return raw;
  if (typeof raw === 'string' && /^(>=|<=|<>|>|<|=)\s*/.test(raw.trim())) return criteriaFn(spec)(v);
  if (typeof raw === 'string' && WILDCARD.test(raw) && typeof v === 'string') {
    return wildcardToRe(raw).test(v);
  }
  return asTest(compare('=', v, raw));
}

function asTest(r: Value): boolean | ErrorValue {
  if (typeof r === 'boolean') return r;
  if (isError(r)) return r;
  return r !== null && r !== '' && r !== 0;
}

// --- lazy / structural functions -----------------------------------------

export const LAZY = new Set([
  'IF',
  'IFS',
  'IFERROR',
  'IFNA',
  'SWITCH',
  'AND',
  'OR',
  'ROW',
  'COLUMN',
  'ROWS',
  'COLUMNS',
  'OFFSET',
]);

function boundsOf(node: Node | undefined): { r1: number; c1: number; r2: number; c2: number } | null {
  if (!node) return null;
  if (node.k === 'ref') return { r1: node.r, c1: node.c, r2: node.r, c2: node.c };
  if (node.k === 'range') return { r1: node.r1, c1: node.c1, r2: node.r2, c2: node.c2 };
  return null;
}

export function lazyCall(name: string, nodes: Node[], ctx: FunctionCtx, tabId: string, r: number, c: number): Value | undefined {
  const ev = (n: Node | undefined): Value => (n ? ctx.eval(n, tabId, r, c) : null);

  switch (name) {
    case 'IF': {
      const cond = bool(ev(nodes[0]));
      if (isError(cond)) return nodes.length > 2 ? ev(nodes[2]) : cond;
      return cond ? ev(nodes[1]) : nodes.length > 2 ? ev(nodes[2]) : false;
    }
    case 'IFS': {
      for (let i = 0; i + 1 < nodes.length; i += 2) {
        const hit = bool(ev(nodes[i]));
        if (isError(hit)) return hit;
        if (hit) return ev(nodes[i + 1]);
      }
      return err(ERR.NOT_FOUND);
    }
    case 'IFERROR': {
      const v = ev(nodes[0]);
      return isError(v) ? ev(nodes[1]) : v;
    }
    case 'IFNA': {
      const v = ev(nodes[0]);
      return isError(v) && v.e === ERR.NOT_FOUND ? ev(nodes[1]) : v;
    }
    case 'SWITCH': {
      const subject = ev(nodes[0]);
      if (isError(subject)) return subject;
      for (let i = 1; i + 1 < nodes.length; i += 2) {
        const spec = nodes[i];
        const hit = matchValue(subject, spec.k === 'str' ? spec.v : ev(spec));
        if (isError(hit)) return hit;
        if (hit) return ev(nodes[i + 1]);
      }
      return nodes.length % 2 === 0 ? ev(nodes[nodes.length - 1]) : err(ERR.NOT_FOUND);
    }
    case 'AND':
    case 'OR': {
      let acc = name === 'AND';
      for (const node of nodes) {
        const value = ev(node);
        const list = Array.isArray(value) ? (value as Value[][]).flat() : [value];
        for (const item of list) {
          const b = bool(item);
          if (isError(b)) return b;
          if (name === 'AND' && !b) return false;
          if (name === 'OR' && b) return true;
          acc = b;
        }
      }
      return acc;
    }
    case 'ROW':
      return (boundsOf(nodes[0])?.r1 ?? r) + 1;
    case 'COLUMN':
      return (boundsOf(nodes[0])?.c1 ?? c) + 1;
    case 'ROWS': {
      const b = boundsOf(nodes[0]);
      return b ? b.r2 - b.r1 + 1 : 1;
    }
    case 'COLUMNS': {
      const b = boundsOf(nodes[0]);
      return b ? b.c2 - b.c1 + 1 : 1;
    }
    case 'OFFSET': {
      const b = boundsOf(nodes[0]);
      const rows = n1(nodes[1] ? ev(nodes[1]) : undefined, 0);
      const cols = n1(nodes[2] ? ev(nodes[2]) : undefined, 0);
      if (isError(rows) || isError(cols)) return isError(rows) ? rows : cols;
      const nr = (b?.r1 ?? r) + Math.trunc(rows);
      const nc = (b?.c1 ?? c) + Math.trunc(cols);
      if (nr < 0 || nc < 0) return err(ERR.REF);
      return ctx.cell(tabId, nr, nc);
    }
    default:
      return undefined;
  }
}

// --- function registry ----------------------------------------------------

export const FUNCTIONS: Record<string, Fn> = {
  SUM: (a) => {
    const list = nums(a);
    return isError(list) ? list : list.reduce((x, y) => x + y, 0);
  },
  PRODUCT: (a) => {
    const list = nums(a);
    return isError(list) ? list : list.length ? list.reduce((x, y) => x * y, 1) : 0;
  },
  ABS: (a) => wrap(n1(a[0]), Math.abs),
  SIGN: (a) => wrap(n1(a[0]), Math.sign),
  INT: (a) => wrap(n1(a[0]), Math.floor),
  TRUNC: (a) =>
    wrap(n1(a[0]), (n) => {
      const f = Math.pow(10, Math.trunc(Number(n1(a[1], 0)) || 0));
      return Math.trunc(n * f) / f;
    }),
  ROUND: (a) =>
    wrap(n1(a[0]), (n) => {
      const f = Math.pow(10, Math.trunc(Number(n1(a[1], 0)) || 0));
      const scaled = n * f;
      return (scaled < 0 ? -1 : 1) * Math.round(Math.abs(scaled)) / f;
    }),
  ROUNDUP: (a) =>
    wrap(n1(a[0]), (n) => {
      const f = Math.pow(10, Math.trunc(Number(n1(a[1], 0)) || 0));
      return (n < 0 ? -1 : 1) * Math.ceil(Math.abs(n) * f) / f;
    }),
  ROUNDDOWN: (a) =>
    wrap(n1(a[0]), (n) => {
      const f = Math.pow(10, Math.trunc(Number(n1(a[1], 0)) || 0));
      return (n < 0 ? -1 : 1) * Math.floor(Math.abs(n) * f) / f;
    }),
  CEILING: (a) =>
    wrap(n1(a[0]), (n) => {
      const s = Number(n1(a[1], 1)) || 0;
      return s === 0 ? 0 : Math.ceil(n / s) * s;
    }),
  FLOOR: (a) => {
    const n = n1(a[0]);
    const s = Number(n1(a[1], 1)) || 0;
    if (isError(n)) return n;
    return s === 0 ? err(ERR.DIV0) : Math.floor(n / s) * s;
  },
  MOD: (a) => {
    const x = n1(a[0]);
    const y = n1(a[1]);
    if (isError(x)) return x;
    if (isError(y)) return y;
    if (y === 0) return err(ERR.DIV0);
    return x - y * Math.floor(x / y);
  },
  POWER: (a) => {
    const x = n1(a[0]);
    const y = n1(a[1]);
    if (isError(x)) return x;
    if (isError(y)) return y;
    return Math.pow(x, y);
  },
  SQRT: (a) => {
    const x = n1(a[0]);
    if (isError(x)) return x;
    return x < 0 ? err(ERR.NUM) : Math.sqrt(x);
  },
  EXP: (a) => wrap(n1(a[0]), Math.exp),
  LN: (a) => {
    const x = n1(a[0]);
    if (isError(x)) return x;
    return x <= 0 ? err(ERR.NUM) : Math.log(x);
  },
  LOG10: (a) => {
    const x = n1(a[0]);
    if (isError(x)) return x;
    return x <= 0 ? err(ERR.NUM) : Math.log10(x);
  },
  LOG: (a) => {
    const x = n1(a[0]);
    const b = a.length > 1 ? n1(a[1], Math.E) : Math.E;
    if (isError(x)) return x;
    if (isError(b)) return b;
    if (x <= 0 || b <= 0 || b === 1) return err(ERR.NUM);
    return Math.log(x) / Math.log(b);
  },
  PI: () => Math.PI,
  RAND: () => Math.random(),
  RANDBETWEEN: (a) => {
    const lo = n1(a[0]);
    const hi = n1(a[1]);
    if (isError(lo)) return lo;
    if (isError(hi)) return hi;
    return Math.floor(Math.random() * (Math.trunc(hi) - Math.trunc(lo) + 1)) + Math.trunc(lo);
  },
  SUMSQ: (a) => {
    const list = nums(a);
    return isError(list) ? list : list.reduce((s, n) => s + n * n, 0);
  },
  SUMPRODUCT: (a) => {
    const matrices = a.map(matrixOf);
    if (!matrices.length) return 0;
    const rows = Math.max(...matrices.map((m) => m.length));
    const cols = Math.max(...matrices.map((m) => Math.max(0, ...m.map((x) => x.length))));
    let total = 0;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        let term = 1;
        for (const m of matrices) {
          const v = m[r]?.[c] ?? null;
          if (isError(v)) return v;
          const n = v === null || v === '' ? 0 : num(v);
          if (isError(n)) return n;
          term *= n;
        }
        total += term;
      }
    }
    return total;
  },

  MIN: (a) => {
    const list = nums(a);
    return isError(list) ? list : list.length ? Math.min(...list) : 0;
  },
  MAX: (a) => {
    const list = nums(a);
    return isError(list) ? list : list.length ? Math.max(...list) : 0;
  },
  AVERAGE: (a) => {
    const list = nums(a);
    if (isError(list)) return list;
    return list.length ? list.reduce((x, y) => x + y, 0) / list.length : err(ERR.DIV0);
  },
  MEDIAN: (a) => {
    const list = nums(a);
    if (isError(list)) return list;
    if (!list.length) return err(ERR.NUM);
    const s = [...list].sort((x, y) => x - y);
    const mid = s.length >> 1;
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
  },
  STDEV: (a) => varianceOf(nums(a), 1),
  STDEV_S: (a) => varianceOf(nums(a), 1),
  STDEVP: (a) => varianceOf(nums(a), 0),
  STDEV_P: (a) => varianceOf(nums(a), 0),
  VAR: (a) => varianceOf(nums(a), 1, true),
  VARP: (a) => varianceOf(nums(a), 0, true),
  COUNT: (a) =>
    countWhere(a, (v) => (typeof v === 'number' ? 1 : typeof v === 'boolean' ? 1 : typeof v === 'string' && v !== '' && !Number.isNaN(Number(v)) ? 1 : 0)),
  COUNTA: (a) => countWhere(a, (v) => (v === null || v === '' ? 0 : 1)),
  COUNTBLANK: (a) => countWhere(a, (v) => (v === null || v === '' ? 1 : 0)),
  COUNTIF: (a) => {
    const range = matrixOf(a[0]);
    const test = criteriaFn(a[1]);
    let n = 0;
    for (const row of range) {
      for (const v of row) {
        const hit = test(v);
        if (isError(hit)) return hit;
        if (hit) n++;
      }
    }
    return n;
  },
  COUNTIFS: (a) => {
    const ps = pairs(a, 0);
    if (!ps.length) return 0;
    const rows = ps[0].range.length;
    const cols = ps[0].range[0]?.length ?? 0;
    let n = 0;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        let all = true;
        for (const p of ps) {
          const hit = p.test(p.range[r]?.[c] ?? null);
          if (isError(hit)) return hit;
          if (!hit) {
            all = false;
            break;
          }
        }
        if (all) n++;
      }
    }
    return n;
  },
  SUMIF: (a) => {
    const range = matrixOf(a[0]);
    const test = criteriaFn(a[1]);
    const sum = a.length > 2 ? matrixOf(a[2]) : range;
    let total = 0;
    for (let r = 0; r < range.length; r++) {
      for (let c = 0; c < (range[r]?.length ?? 0); c++) {
        const hit = test(range[r][c]);
        if (isError(hit)) return hit;
        if (!hit) continue;
        const v = sum[r]?.[c] ?? null;
        if (v === null || v === '' || isError(v)) continue;
        const n = num(v);
        if (isError(n)) return n;
        total += n;
      }
    }
    return total;
  },
  SUMIFS: (a) => {
    const sum = matrixOf(a[0]);
    const ps = pairs(a, 1);
    let total = 0;
    for (let r = 0; r < sum.length; r++) {
      for (let c = 0; c < (sum[r]?.length ?? 0); c++) {
        let hit = true;
        for (const p of ps) {
          const t = p.test(p.range[r]?.[c] ?? null);
          if (isError(t)) return t;
          if (!t) {
            hit = false;
            break;
          }
        }
        if (!hit) continue;
        const v = sum[r][c];
        if (v === null || v === '' || isError(v)) continue;
        const n = num(v);
        if (isError(n)) return n;
        total += n;
      }
    }
    return total;
  },
  AVERAGEIF: (a) => {
    const range = matrixOf(a[0]);
    const test = criteriaFn(a[1]);
    const src = a.length > 2 ? matrixOf(a[2]) : range;
    let total = 0;
    let n = 0;
    for (let r = 0; r < range.length; r++) {
      for (let c = 0; c < (range[r]?.length ?? 0); c++) {
        const hit = test(range[r][c]);
        if (isError(hit)) return hit;
        if (!hit) continue;
        const v = src[r]?.[c];
        if (v === null || v === '' || isError(v)) continue;
        const x = num(v);
        if (isError(x)) continue;
        total += x;
        n++;
      }
    }
    return n ? total / n : err(ERR.DIV0);
  },
  AVERAGEIFS: (a) => {
    const src = matrixOf(a[0]);
    const ps = pairs(a, 1);
    let total = 0;
    let n = 0;
    for (let r = 0; r < src.length; r++) {
      for (let c = 0; c < (src[r]?.length ?? 0); c++) {
        let hit = true;
        for (const p of ps) {
          const t = p.test(p.range[r]?.[c] ?? null);
          if (isError(t)) return t;
          if (!t) {
            hit = false;
            break;
          }
        }
        if (!hit) continue;
        const v = src[r][c];
        if (v === null || v === '' || isError(v)) continue;
        const x = num(v);
        if (isError(x)) continue;
        total += x;
        n++;
      }
    }
    return n ? total / n : err(ERR.DIV0);
  },
  LARGE: (a) => {
    const list = nums([a[0]]);
    const k = n1(a[1]);
    if (isError(list)) return list;
    if (isError(k)) return k;
    const s = [...list].sort((x, y) => y - x);
    return s[Math.trunc(k) - 1] ?? err(ERR.NUM);
  },
  SMALL: (a) => {
    const list = nums([a[0]]);
    const k = n1(a[1]);
    if (isError(list)) return list;
    if (isError(k)) return k;
    const s = [...list].sort((x, y) => x - y);
    return s[Math.trunc(k) - 1] ?? err(ERR.NUM);
  },
  RANK: (a) => {
    const target = n1(a[0]);
    const list = nums([a[1]]);
    if (isError(target)) return target;
    if (isError(list)) return list;
    const desc = a.length > 2 ? bool(scalar(a[2])) !== false : true;
    const sorted = [...list].sort((x, y) => (desc ? y - x : x - y));
    const idx = sorted.indexOf(target);
    return idx < 0 ? err(ERR.NOT_FOUND) : idx + 1;
  },

  LEN: (a) => {
    const s = s1(a[0]);
    return isError(s) ? s : String(s).length;
  },
  LEFT: (a) => {
    const s = s1(a[0]);
    if (isError(s)) return s;
    const k = Math.max(0, Math.trunc(Number(n1(a[1], 1)) || 0));
    return String(s).slice(0, k);
  },
  RIGHT: (a) => {
    const s = s1(a[0]);
    if (isError(s)) return s;
    const k = Math.max(0, Math.trunc(Number(n1(a[1], 1)) || 0));
    const str = String(s);
    return k >= str.length ? str : str.slice(str.length - k);
  },
  MID: (a) => {
    const s = s1(a[0]);
    if (isError(s)) return s;
    const start = Math.trunc(Number(n1(a[1], 1)) || 0);
    const len = Math.trunc(Number(n1(a[2], 0)) || 0);
    if (start < 1 || len < 0) return err(ERR.VALUE);
    return String(s).slice(start - 1, start - 1 + len);
  },
  REPLACE: (a) => {
    const s = s1(a[0]);
    if (isError(s)) return s;
    const start = Math.trunc(Number(n1(a[1], 1)) || 0);
    const len = Math.trunc(Number(n1(a[2], 0)) || 0);
    const ins = s1(a[3]);
    if (isError(ins)) return ins;
    const str = String(s);
    if (start < 1 || len < 0) return err(ERR.VALUE);
    return str.slice(0, start - 1) + String(ins) + str.slice(start - 1 + len);
  },
  UPPER: (a) => {
    const s = s1(a[0]);
    return isError(s) ? s : String(s).toUpperCase();
  },
  LOWER: (a) => {
    const s = s1(a[0]);
    return isError(s) ? s : String(s).toLowerCase();
  },
  PROPER: (a) => {
    const s = s1(a[0]);
    return isError(s) ? s : String(s).replace(/[A-Za-zÀ-ɏ]+/g, (w) => w[0].toUpperCase() + w.slice(1).toLowerCase());
  },
  TRIM: (a) => {
    const s = s1(a[0]);
    return isError(s) ? s : String(s).trim().replace(/\s+/g, ' ');
  },
  CLEAN: (a) => {
    const s = s1(a[0]);
    return isError(s) ? s : String(s).replace(/[\u0000-\u001f]/g, '');
  },
  REPT: (a) => {
    const s = s1(a[0]);
    const n = n1(a[1]);
    if (isError(s) || isError(n)) return isError(s) ? s : n;
    return String(s).repeat(Math.min(20000, Math.max(0, Math.trunc(n))));
  },
  CONCAT: (a) => {
    let out = '';
    for (const v of each(a)) {
      if (isError(v)) return v;
      out += text(v);
    }
    return out;
  },
  TEXTJOIN: (a) => {
    const sep = s1(a[0]);
    if (isError(sep)) return sep;
    const skip = bool(scalar(a[1])) === true;
    const parts: string[] = [];
    for (const v of each(a.slice(2))) {
      if (isError(v)) return v;
      const s = text(v);
      if (isError(s)) return s;
      if (skip && s === '') continue;
      parts.push(s);
    }
    return parts.join(String(sep));
  },
  TEXT: (a) => {
    const v = scalar(a[0]);
    const fmt = s1(a[1]);
    if (isError(v)) return v;
    if (isError(fmt)) return fmt;
    if (typeof v === 'number') return formatValue(v, String(fmt));
    if (typeof v === 'string') {
      const serial = parseDateSerial(v);
      if (serial !== null) return formatValue(serial, String(fmt));
    }
    return text(v);
  },
  FIND: (a) => {
    const needle = s1(a[0]);
    const hay = s1(a[1]);
    if (isError(needle) || isError(hay)) return isError(needle) ? needle : hay;
    const from = Math.trunc(Number(n1(a[2], 1)) || 1);
    const idx = String(hay).indexOf(String(needle), from - 1);
    return idx < 0 ? err(ERR.NOT_FOUND) : idx + 1;
  },
  SEARCH: (a) => {
    const needle = s1(a[0]);
    const hay = s1(a[1]);
    if (isError(needle) || isError(hay)) return isError(needle) ? needle : hay;
    const from = Math.trunc(Number(n1(a[2], 1)) || 1);
    const idx = String(hay).toLowerCase().indexOf(String(needle).toLowerCase(), from - 1);
    return idx < 0 ? err(ERR.NOT_FOUND) : idx + 1;
  },
  SUBSTITUTE: (a) => {
    const s = s1(a[0]);
    const from = s1(a[1]);
    const to = s1(a[2]);
    if (isError(s) || isError(from) || isError(to)) return isError(s) ? s : isError(from) ? from : to;
    const which = a.length > 3 ? Math.trunc(Number(n1(a[3], 0)) || 0) : 0;
    const str = String(s);
    const needle = String(from);
    if (!needle) return str;
    if (which > 0) {
      let idx = -1;
      for (let i = 0; i < which; i++) {
        idx = str.indexOf(needle, idx + 1);
        if (idx < 0) return str;
      }
      return str.slice(0, idx) + String(to) + str.slice(idx + needle.length);
    }
    return str.split(needle).join(String(to));
  },
  VALUE: (a) => {
    const v = scalar(a[0]);
    if (isError(v)) return v;
    if (typeof v === 'number') return v;
    if (typeof v === 'string') {
      const dateSerial = parseDateSerial(v);
      if (dateSerial !== null) return dateSerial;
      const n = Number(v.trim().replace(/[,\s]/g, '').replace(/[¥$€£]/g, ''));
      return Number.isNaN(n) ? err(ERR.VALUE) : n;
    }
    return err(ERR.VALUE);
  },
  T: (a) => {
    const v = scalar(a[0]);
    return typeof v === 'string' ? v : '';
  },
  N: (a) => {
    const v = scalar(a[0]);
    if (typeof v === 'number') return v;
    if (typeof v === 'boolean') return v ? 1 : 0;
    return 0;
  },
  EXACT: (a) => {
    const x = s1(a[0]);
    const y = s1(a[1]);
    if (isError(x) || isError(y)) return isError(x) ? x : y;
    return String(x) === String(y);
  },
  CHAR: (a) => {
    const n = n1(a[0]);
    if (isError(n)) return n;
    return String.fromCharCode(Math.trunc(n));
  },
  CODE: (a) => {
    const s = s1(a[0]);
    if (isError(s) || String(s).length === 0) return err(ERR.VALUE);
    return String(s).charCodeAt(0);
  },

  IF: () => err(ERR.NAME),
  NOT: (a) => {
    const b = bool(scalar(a[0]));
    return isError(b) ? b : !b;
  },
  TRUE: () => true,
  FALSE: () => false,
  ISBLANK: (a) => scalar(a[0]) === null || scalar(a[0]) === '',
  ISERROR: (a) => isError(scalar(a[0])),
  ISNA: (a) => {
    const v = scalar(a[0]);
    return isError(v) && v.e === ERR.NOT_FOUND;
  },
  ISNUMBER: (a) => typeof scalar(a[0]) === 'number',
  ISTEXT: (a) => typeof scalar(a[0]) === 'string',
  ISLOGICAL: (a) => typeof scalar(a[0]) === 'boolean',
  ISODD: (a) => {
    const n = n1(a[0]);
    return isError(n) ? n : Math.abs(Math.trunc(n)) % 2 === 1;
  },
  ISEVEN: (a) => {
    const n = n1(a[0]);
    return isError(n) ? n : Math.abs(Math.trunc(n)) % 2 === 0;
  },

  TODAY: (_a, ctx) => Math.floor(toSerial(ctx.now())),
  NOW: (_a, ctx) => toSerial(ctx.now()),
  DATE: (a) => {
    const y = n1(a[0]);
    const m = n1(a[1]);
    const d = n1(a[2]);
    if (isError(y) || isError(m) || isError(d)) return isError(y) ? y : isError(m) ? m : d;
    const date = new Date(Date.UTC(Math.trunc(y), Math.trunc(m) - 1, Math.trunc(d)));
    return toSerial(date);
  },
  DATEVALUE: (a) => {
    const s = s1(a[0]);
    if (isError(s)) return s;
    const serial = parseDateSerial(String(s));
    return serial === null ? err(ERR.VALUE) : serial;
  },
  TIMEVALUE: (a) => {
    const s = s1(a[0]);
    if (isError(s)) return s;
    const m = /^(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?$/.exec(String(s).trim());
    if (!m) return err(ERR.VALUE);
    return (Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3] ?? 0)) / 86400;
  },
  TIME: (a) => {
    const h = n1(a[0]);
    const m = n1(a[1]);
    const s = n1(a[2], 0);
    if (isError(h) || isError(m) || isError(s)) return isError(h) ? h : isError(m) ? m : s;
    return (Math.trunc(h) * 3600 + Math.trunc(m) * 60 + Math.trunc(Number(s))) / 86400;
  },
  YEAR: (a) => datePart(a[0], (d) => d.getUTCFullYear()),
  MONTH: (a) => datePart(a[0], (d) => d.getUTCMonth() + 1),
  DAY: (a) => datePart(a[0], (d) => d.getUTCDate()),
  HOUR: (a) => dayFraction(a[0], (f) => Math.floor(f * 24)),
  MINUTE: (a) => dayFraction(a[0], (f) => Math.floor(f * 1440) % 60),
  SECOND: (a) => dayFraction(a[0], (f) => Math.floor(f * 86400) % 60),
  WEEKDAY: (a) => datePart(a[0], (d) => (d.getUTCDay() === 0 ? 7 : d.getUTCDay())),
  DAYS: (a) => {
    const x = serialArg(a[0]);
    const y = serialArg(a[1]);
    if (isError(x) || isError(y)) return isError(x) ? x : y;
    return Math.trunc(x) - Math.trunc(y);
  },
  DAYS365: (a) => {
    const x = serialArg(a[0]);
    const y = serialArg(a[1]);
    if (isError(x) || isError(y)) return isError(x) ? x : y;
    return Math.round((x - y) * 365.25) || Math.trunc(x - y);
  },
  DATEDIF: (a) => {
    const from = serialArg(a[0]);
    const to = serialArg(a[1]);
    const unit = s1(a[2]);
    if (isError(from) || isError(to)) return isError(from) ? from : to;
    if (isError(unit)) return unit;
    const d1 = fromSerial(Math.trunc(from));
    const d2 = fromSerial(Math.trunc(to));
    if (d2 < d1) return err(ERR.NUM);
    const u = String(unit).toUpperCase();
    if (u === 'Y') {
      let years = d2.getUTCFullYear() - d1.getUTCFullYear();
      if (d2.getUTCMonth() < d1.getUTCMonth() || (d2.getUTCMonth() === d1.getUTCMonth() && d2.getUTCDate() < d1.getUTCDate())) years--;
      return years;
    }
    if (u === 'M') {
      return (d2.getUTCFullYear() - d1.getUTCFullYear()) * 12 + (d2.getUTCMonth() - d1.getUTCMonth()) - (d2.getUTCDate() < d1.getUTCDate() ? 1 : 0);
    }
    return Math.trunc((d2.getTime() - d1.getTime()) / 86400000);
  },
  EDATE: (a) => {
    const s = serialArg(a[0]);
    const m = n1(a[1]);
    if (isError(s) || isError(m)) return isError(s) ? s : m;
    const d = fromSerial(Math.trunc(s));
    const day = d.getUTCDate();
    const next = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + Math.trunc(m), 1));
    next.setUTCDate(Math.min(day, daysInMonth(next.getUTCFullYear(), next.getUTCMonth())));
    return toSerial(next);
  },
  EOMONTH: (a) => {
    const s = serialArg(a[0]);
    const m = n1(a[1], 0);
    if (isError(s) || isError(m)) return isError(s) ? s : m;
    const d = fromSerial(Math.trunc(s));
    const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + Math.trunc(m) + 1, 0));
    return toSerial(target);
  },

  VLOOKUP: (a) => lookup2d(a, false),
  HLOOKUP: (a) => lookup2d(a, true),
  LOOKUP: (a) => {
    const value = scalar(a[0]);
    const vector = matrixOf(a[1]).flat();
    const result = a.length > 2 ? matrixOf(a[2]).flat() : vector;
    let best = -1;
    for (let i = 0; i < vector.length; i++) {
      const cmp = compare('<=', value, vector[i]);
      if (cmp === true) best = i;
    }
    return best < 0 ? err(ERR.NOT_FOUND) : result[best] ?? err(ERR.REF);
  },
  XLOOKUP: (a) => {
    const value = scalar(a[0]);
    const lookup = matrixOf(a[1]).flat();
    const returnRange = matrixOf(a[2]).flat();
    const notFound = a[3] !== undefined ? scalar(a[3]) : err(ERR.NOT_FOUND);
    const mode = a[4] !== undefined ? scalar(a[4]) : 0;
    for (let i = 0; i < lookup.length; i++) {
      const hit = compare('=', value, lookup[i]);
      if (hit === true) return returnRange[i] ?? err(ERR.REF);
      if (isError(hit)) return hit;
    }
    if (Number(mode) === -1) {
      let best = -1;
      let bestDiff = Infinity;
      for (let i = 0; i < lookup.length; i++) {
        const cmp = compareValuesDiff(value, lookup[i]);
        if (cmp === null) continue;
        if (Math.abs(cmp) < bestDiff) {
          bestDiff = Math.abs(cmp);
          best = i;
        }
      }
      if (best >= 0) return returnRange[best] ?? err(ERR.REF);
    }
    return notFound;
  },
  INDEX: (a) => {
    const m = matrixOf(a[0]);
    const row = n1(a[1], 0);
    const col = a.length > 2 ? n1(a[2], 0) : 0;
    if (isError(row) || isError(col)) return isError(row) ? row : col;
    if (!m.length) return err(ERR.REF);
    const rows = m.length;
    const cols = Math.max(...m.map((r) => r.length));
    const r = Math.trunc(row);
    const c = Math.trunc(col);
    if (rows === 1 && cols > 1 && c === 0) return m[0][r - 1] ?? err(ERR.REF);
    if (cols === 1 && rows > 1 && c === 0) return m[r - 1]?.[0] ?? err(ERR.REF);
    if (r === 0) {
      const picked = m.map((x) => x[c - 1] ?? null);
      return picked.length === 1 ? picked[0] : (picked as unknown as Value);
    }
    if (c === 0) {
      const line = m[r - 1] ?? [];
      return line.length === 1 ? line[0] : (line as unknown as Value);
    }
    const v = m[r - 1]?.[c - 1];
    return v === undefined ? err(ERR.REF) : v;
  },
  MATCH: (a) => {
    const value = scalar(a[0]);
    const list = matrixOf(a[1]).flat();
    const type = Math.trunc(Number(n1(a[2], 1)) || 0);
    if (type === 0) {
      for (let i = 0; i < list.length; i++) {
        const hit = matchValue(list[i], value);
        if (isError(hit)) return hit;
        if (hit) return i + 1;
      }
      return err(ERR.NOT_FOUND);
    }
    if (type === -1) {
      for (let i = 0; i < list.length; i++) {
        const cmp = compare('>=', value, list[i]);
        if (cmp === true && i + 1 < list.length) {
          const next = compare('>=', value, list[i + 1]);
          if (next !== true) return i + 1;
        }
        if (cmp === true && i + 1 === list.length) return i + 1;
      }
      return err(ERR.NOT_FOUND);
    }
    let best = -1;
    for (let i = 0; i < list.length; i++) {
      const cmp = compare('<=', list[i], value);
      if (cmp === true) best = i;
    }
    return best < 0 ? err(ERR.NOT_FOUND) : best + 1;
  },
  CHOOSE: (a) => {
    const idx = n1(a[0]);
    if (isError(idx)) return idx;
    return scalar(a[Math.trunc(idx)]) ?? err(ERR.NUM);
  },
  ADDRESS: (a) => {
    const r = n1(a[0]);
    const c = n1(a[1]);
    if (isError(r) || isError(c)) return isError(r) ? r : c;
    const absType = Math.trunc(Number(n1(a[2], 1)) || 0);
    const colAbs = absType === 1 || absType === 2;
    const rowAbs = absType === 1 || absType === 3;
    return refText(Math.trunc(r) - 1, Math.trunc(c) - 1, rowAbs, colAbs);
  },
};

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
}

function serialArg(a: Arg | undefined): number | ErrorValue {
  const v = scalar(a);
  if (isError(v)) return v;
  if (v === null || v === '') return 0;
  if (typeof v === 'number') return v;
  const s = parseDateSerial(String(v));
  if (s !== null) return s;
  const n = Number(v);
  return Number.isNaN(n) ? err(ERR.VALUE) : n;
}

function datePart(a: Arg | undefined, pick: (d: Date) => number): Value {
  const s = serialArg(a);
  if (isError(s)) return s;
  return pick(fromSerial(Math.trunc(s)));
}

function dayFraction(a: Arg | undefined, pick: (fraction: number) => number): Value {
  const s = serialArg(a);
  if (isError(s)) return s;
  return pick(s - Math.floor(s));
}

function compareValuesDiff(a: Value, b: Value): number | null {
  const cmp = compare('<', a, b);
  const eq = compare('=', a, b);
  if (isError(cmp) || isError(eq)) return null;
  if (eq) return 0;
  return cmp ? -1 : 1;
}

function lookup2d(a: Arg[], horizontal: boolean): Value {
  const value = scalar(a[0]);
  const table = horizontal ? transpose(matrixOf(a[1])) : matrixOf(a[1]);
  const colIdx = Math.trunc(Number(n1(a[2], 1)) || 0);
  const approx = a.length > 3 ? bool(scalar(a[3])) !== false : true;
  if (!table.length) return err(ERR.REF);
  if (!approx) {
    for (const line of table) {
      const hit = matchValue(line[0], value);
      if (isError(hit)) return hit;
      if (hit) return line[colIdx - 1] ?? err(ERR.REF);
    }
    return err(ERR.NOT_FOUND);
  }
  let best = -1;
  for (let i = 0; i < table.length; i++) {
    const cmp = compare('<=', table[i][0], value);
    if (cmp === true) best = i;
  }
  if (best < 0) return err(ERR.NOT_FOUND);
  return table[best][colIdx - 1] ?? err(ERR.REF);
}

function transpose(m: Value[][]): Value[][] {
  const rows = m.length;
  const cols = Math.max(0, ...m.map((r) => r.length));
  const out: Value[][] = [];
  for (let c = 0; c < cols; c++) {
    const line: Value[] = [];
    for (let r = 0; r < rows; r++) line.push(m[r][c] ?? null);
    out.push(line);
  }
  return out;
}

export function callFunction(name: string): Fn | undefined {
  return FUNCTIONS[name];
}

export function functionNames(): string[] {
  return Object.keys(FUNCTIONS).sort();
}
