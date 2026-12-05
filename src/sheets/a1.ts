// A1 addressing helpers. Shared by the server and the browser, so this file
// must stay free of any Node API.

export interface Ref {
  r: number;
  c: number;
  ar: boolean;
  ac: boolean;
}

export interface Rect {
  r1: number;
  c1: number;
  r2: number;
  c2: number;
}

export function colName(c: number): string {
  let n = c + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

export function colIndex(name: string): number {
  let n = 0;
  for (let i = 0; i < name.length; i++) {
    const code = name.toUpperCase().charCodeAt(i);
    if (code < 65 || code > 90) return -1;
    n = n * 26 + (code - 64);
  }
  return n - 1;
}

const REF_RE = /^(\$?)([A-Za-z]{1,3})(\$?)([1-9][0-9]{0,6})$/;

export function parseRefText(text: string): Ref | null {
  const m = REF_RE.exec(text);
  if (!m) return null;
  const c = colIndex(m[2]);
  if (c < 0) return null;
  return {
    c,
    r: Number(m[4]) - 1,
    ac: m[1] === '$',
    ar: m[3] === '$',
  };
}

export function refText(r: number, c: number, ar = false, ac = false): string {
  return `${ac ? '$' : ''}${colName(c)}${ar ? '$' : ''}${r + 1}`;
}

/** Sparse-map key for a cell, e.g. "B7". */
export function key(r: number, c: number): string {
  return `${colName(c)}${r + 1}`;
}

const KEY_RE = /^([A-Za-z]{1,3})([1-9][0-9]{0,6})$/;

export function parseKey(k: string): { r: number; c: number } | null {
  const m = KEY_RE.exec(k);
  if (!m) return null;
  const c = colIndex(m[1]);
  if (c < 0) return null;
  return { c, r: Number(m[2]) - 1 };
}

const RANGE_RE = /^\$?([A-Za-z]{1,3})\$?([1-9][0-9]{0,6})\$?(:\$?([A-Za-z]{1,3})\$?([1-9][0-9]{0,6}))?$/;

export function parseRangeText(text: string): Rect | null {
  const m = RANGE_RE.exec(text.trim());
  if (!m) return null;
  const c1 = colIndex(m[1]);
  if (c1 < 0) return null;
  const r1 = Number(m[2]) - 1;
  if (!m[4]) return { r1, c1, r2: r1, c2: c1 };
  const c2 = colIndex(m[4]);
  if (c2 < 0) return null;
  const r2 = Number(m[5]) - 1;
  return { r1: Math.min(r1, r2), c1: Math.min(c1, c2), r2: Math.max(r1, r2), c2: Math.max(c1, c2) };
}

export function rangeText(rect: Rect): string {
  const a = refText(rect.r1, rect.c1);
  if (rect.r1 === rect.r2 && rect.c1 === rect.c2) return a;
  return `${a}:${refText(rect.r2, rect.c2)}`;
}

export function rectSize(rect: Rect): number {
  return (rect.r2 - rect.r1 + 1) * (rect.c2 - rect.c1 + 1);
}

export function rectContains(rect: Rect, r: number, c: number): boolean {
  return r >= rect.r1 && r <= rect.r2 && c >= rect.c1 && c <= rect.c2;
}

export function unionRect(a: Rect, b: Rect): Rect {
  return {
    r1: Math.min(a.r1, b.r1),
    c1: Math.min(a.c1, b.c1),
    r2: Math.max(a.r2, b.r2),
    c2: Math.max(a.c2, b.c2),
  };
}
