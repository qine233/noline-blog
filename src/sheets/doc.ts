import { key, parseKey, parseRangeText, refText, type Rect } from './a1.js';
import { tokenize } from './formula/token.js';
import type { Value } from './formula/types.js';

export interface CellStyle {
  b?: 1;
  i?: 1;
  u?: 1;
  fg?: string;
  bg?: string;
  ha?: 'l' | 'c' | 'r';
  va?: 't' | 'm' | 'b';
  fmt?: string;
  wrap?: 1;
  bd?: number;
}

export interface Cell {
  /** Formula source, always stored with the leading "=". */
  f?: string;
  v?: Value;
  s?: CellStyle;
}

export interface SheetTab {
  id: string;
  name: string;
  rows: number;
  cols: number;
  cells: Record<string, Cell>;
  widths: Record<string, number>;
  heights: Record<string, number>;
  merges: string[];
  frozen: { r: number; c: number };
}

export interface SheetDoc {
  format: 1;
  tabs: SheetTab[];
  active: string;
}

export const DEFAULT_ROWS = 200;
export const DEFAULT_COLS = 26;
export const MAX_ROWS = 100000;
export const MAX_COLS = 512;

export function newTab(name: string, rows = DEFAULT_ROWS, cols = DEFAULT_COLS): SheetTab {
  return {
    id: `t${Math.random().toString(36).slice(2, 10)}`,
    name,
    rows,
    cols,
    cells: {},
    widths: {},
    heights: {},
    merges: [],
    frozen: { r: 0, c: 0 },
  };
}

export function createDoc(): SheetDoc {
  const tab = newTab('Sheet1');
  return { format: 1, tabs: [tab], active: tab.id };
}

/** Repairs a doc coming from the DB or the browser so the rest can trust it. */
export function normalizeDoc(raw: unknown): SheetDoc {
  const doc = (raw ?? {}) as Partial<SheetDoc>;
  const tabs = Array.isArray(doc.tabs) ? doc.tabs : [];
  const out: SheetTab[] = tabs.map((t, i) => {
    const tab = t as Partial<SheetTab>;
    return {
      id: typeof tab.id === 'string' && tab.id ? tab.id : `t${i}${Date.now().toString(36)}`,
      name: typeof tab.name === 'string' && tab.name ? tab.name : `Sheet${i + 1}`,
      rows: clampInt(tab.rows, 1, MAX_ROWS, DEFAULT_ROWS),
      cols: clampInt(tab.cols, 1, MAX_COLS, DEFAULT_COLS),
      cells: sanitizeCells(tab.cells),
      widths: sanitizeSizes(tab.widths),
      heights: sanitizeSizes(tab.heights),
      merges: Array.isArray(tab.merges) ? tab.merges.filter((m) => typeof m === 'string' && parseRangeText(m)) : [],
      frozen: {
        r: clampInt(tab.frozen?.r, 0, MAX_ROWS, 0),
        c: clampInt(tab.frozen?.c, 0, MAX_COLS, 0),
      },
    };
  });
  if (!out.length) out.push(newTab('Sheet1'));
  const active = out.some((t) => t.id === doc.active) ? (doc.active as string) : out[0].id;
  return { format: 1, tabs: out, active };
}

function clampInt(v: unknown, min: number, max: number, fallback: number): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

function sanitizeCells(raw: unknown): Record<string, Cell> {
  const out: Record<string, Cell> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!parseKey(k) || !v || typeof v !== 'object') continue;
    const c = v as Partial<Cell>;
    const cell: Cell = {};
    if (typeof c.f === 'string') cell.f = c.f.slice(0, 8000);
    if (typeof c.v === 'string') cell.v = c.v.slice(0, 20000);
    else if (c.v === null || typeof c.v === 'boolean' || typeof c.v === 'number') cell.v = c.v as Value;
    else if (c.v && typeof c.v === 'object' && typeof (c.v as { e?: unknown }).e === 'string') {
      cell.v = { e: String((c.v as { e: string }).e).slice(0, 16) };
    }
    if (c.s && typeof c.s === 'object') cell.s = c.s as CellStyle;
    if (cell.f !== undefined || cell.v !== undefined || cell.s !== undefined) out[k] = cell;
  }
  return out;
}

function sanitizeSizes(raw: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const n = Number(v);
    if (Number.isFinite(n) && n >= 12 && n <= 600) out[k] = Math.round(n);
  }
  return out;
}

export function getTab(doc: SheetDoc, idOrName: string): SheetTab | undefined {
  return doc.tabs.find((t) => t.id === idOrName || t.name === idOrName);
}

export function activeTab(doc: SheetDoc): SheetTab {
  return getTab(doc, doc.active) ?? doc.tabs[0];
}

export function getCell(tab: SheetTab, r: number, c: number): Cell | undefined {
  return tab.cells[key(r, c)];
}

export function setCell(tab: SheetTab, r: number, c: number, cell: Cell | undefined): void {
  const k = key(r, c);
  if (!cell || (cell.f === undefined && cell.v === undefined && cell.s === undefined)) {
    delete tab.cells[k];
    return;
  }
  tab.cells[k] = cell;
}

export interface UsedRange {
  r1: number;
  c1: number;
  r2: number;
  c2: number;
}

export function usedRange(tab: SheetTab): UsedRange | null {
  let r1 = Infinity;
  let c1 = Infinity;
  let r2 = -1;
  let c2 = -1;
  for (const k of Object.keys(tab.cells)) {
    const p = parseKey(k);
    if (!p) continue;
    r1 = Math.min(r1, p.r);
    c1 = Math.min(c1, p.c);
    r2 = Math.max(r2, p.r);
    c2 = Math.max(c2, p.c);
  }
  return r2 < 0 ? null : { r1, c1, r2, c2 };
}

export function ensureBounds(tab: SheetTab, rect: Rect): void {
  tab.rows = Math.max(tab.rows, Math.min(MAX_ROWS, rect.r2 + 1));
  tab.cols = Math.max(tab.cols, Math.min(MAX_COLS, rect.c2 + 1));
}

// --- Reference shifting ---------------------------------------------------
// Inserting or deleting rows/columns must move relative references inside
// formulas, the same way a spreadsheet app does. Tokens carry their source
// offsets, so the rewrite happens in place and keeps the author's formatting.

export function shiftFormula(src: string, axis: 'r' | 'c', at: number, count: number): string {
  if (!src.startsWith('=')) return src;
  let toks: ReturnType<typeof tokenize>;
  try {
    toks = tokenize(src.slice(1));
  } catch {
    return src;
  }
  const edits: { s: number; e: number; raw: string }[] = [];
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.k !== 'ref' || !t.ref) continue;
    const fixed = axis === 'r' ? t.ref.ar : t.ref.ac;
    if (fixed) continue;
    const pos = axis === 'r' ? t.ref.r : t.ref.c;
    // A2 in A2:B6 is a range start; the same token alone is a plain reference.
    const role: 'start' | 'end' | null =
      toks[i + 1]?.k === 'colon' ? 'start' : toks[i - 1]?.k === 'colon' ? 'end' : null;
    const next = shiftPos(pos, at, count, role);
    if (next === BROKEN) {
      edits.push({ s: t.s, e: t.e, raw: '#REF!' });
      continue;
    }
    if (next !== pos) {
      const r = axis === 'r' ? next : t.ref.r;
      const c = axis === 'c' ? next : t.ref.c;
      edits.push({ s: t.s, e: t.e, raw: refText(r, c, t.ref.ar, t.ref.ac) });
    }
  }
  if (!edits.length) return src;
  let out = '=';
  let cursor = 1;
  for (const e of edits) {
    out += src.slice(cursor, e.s + 1) + e.raw;
    cursor = e.e + 1;
  }
  return out + src.slice(cursor);
}

const BROKEN = Number.NaN;

/**
 * Inserting on a range boundary grows the range instead of moving that edge,
 * which is how spreadsheets keep SUM(A2:A6) covering newly inserted rows.
 */
function shiftPos(
  pos: number,
  at: number,
  count: number,
  role: 'start' | 'end' | null,
): number {
  if (count > 0) {
    if (role === 'start') return at < pos ? pos + count : pos;
    return at <= pos ? pos + count : pos;
  }
  const del = -count;
  if (pos >= at && pos < at + del) return role ? at : BROKEN;
  if (pos >= at + del) return pos - del;
  return pos;
}

function shiftAllFormulas(doc: SheetDoc, axis: 'r' | 'c', at: number, count: number): void {
  for (const tab of doc.tabs) {
    for (const cell of Object.values(tab.cells)) {
      if (cell.f) cell.f = shiftFormula(cell.f, axis, at, count);
    }
  }
}

function remapCells(
  tab: SheetTab,
  axis: 'r' | 'c',
  at: number,
  count: number,
): void {
  const next: Record<string, Cell> = {};
  for (const [k, cell] of Object.entries(tab.cells)) {
    const p = parseKey(k);
    if (!p) continue;
    const pos = axis === 'r' ? p.r : p.c;
    if (count < 0 && pos >= at && pos < at - count) continue;
    const moved = count > 0 ? (pos >= at ? pos + count : pos) : pos >= at - count ? pos + count : pos;
    const r = axis === 'r' ? moved : p.r;
    const c = axis === 'c' ? moved : p.c;
    next[key(r, c)] = cell;
  }
  tab.cells = next;
}

function remapSizes(tab: SheetTab, axis: 'r' | 'c', at: number, count: number): void {
  const sizes = axis === 'r' ? tab.heights : tab.widths;
  const next: Record<string, number> = {};
  for (const [k, v] of Object.entries(sizes)) {
    const idx = Number(k);
    if (!Number.isFinite(idx)) continue;
    if (count < 0 && idx >= at && idx < at - count) continue;
    const moved = idx >= at ? idx + count : idx;
    next[String(moved)] = v;
  }
  if (axis === 'r') tab.heights = next;
  else tab.widths = next;
}

function renameRefs(doc: SheetDoc, from: string, to: string): void {
  const quoted = `'${from}'!`;
  // Unquoted names match case-insensitively, which is how they are tokenized.
  const plain = new RegExp(`(^|[^A-Za-z0-9_.'"])${from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}!`, 'gi');
  for (const tab of doc.tabs) {
    for (const cell of Object.values(tab.cells)) {
      if (!cell.f) continue;
      cell.f = cell.f.includes(quoted)
        ? cell.f.split(quoted).join(`'${to}'!`)
        : cell.f.replace(plain, `$1${to}!`);
    }
  }
}

// --- Ops ------------------------------------------------------------------

export type Op =
  | { k: 'set'; tab: string; a1: string; f?: string | null; v?: Value | null; s?: CellStyle | null }
  | { k: 'fill'; tab: string; from: string; to: string; f?: string | null; v?: Value | null; s?: CellStyle | null }
  | { k: 'clear'; tab: string; from: string; to?: string; what?: 'all' | 'content' | 'format' }
  | { k: 'style'; tab: string; from: string; to?: string; s: CellStyle }
  | { k: 'paste'; tab: string; to: string; rows: (string | number | boolean | null)[][] }
  | { k: 'row-ins'; tab: string; at: number; count: number }
  | { k: 'row-del'; tab: string; at: number; count: number }
  | { k: 'col-ins'; tab: string; at: number; count: number }
  | { k: 'col-del'; tab: string; at: number; count: number }
  | { k: 'dim'; tab: string; axis: 'w' | 'h'; at: number; size: number }
  | { k: 'freeze'; tab: string; r: number; c: number }
  | { k: 'merge'; tab: string; from: string; to: string }
  | { k: 'unmerge'; tab: string; from: string }
  | { k: 'tab-add'; name: string }
  | { k: 'tab-rename'; tab: string; name: string }
  | { k: 'tab-del'; tab: string }
  | { k: 'tab-move'; tab: string; to: number }
  | { k: 'grow'; tab: string; rows?: number; cols?: number }
  | { k: 'active'; tab: string };

const CLIP_LIMIT = 20000;

export interface ApplyResult {
  changed: { tab: string; keys: string[] }[];
  structural: boolean;
}

export function applyOps(doc: SheetDoc, ops: Op[]): ApplyResult {
  const touched = new Map<string, Set<string>>();
  let structural = false;
  const add = (tabId: string, k: string) => {
    if (!touched.has(tabId)) touched.set(tabId, new Set());
    touched.get(tabId)!.add(k);
  };
  const addRect = (tab: SheetTab, rect: Rect) => {
    const r2 = Math.min(rect.r2, tab.rows - 1);
    const c2 = Math.min(rect.c2, tab.cols - 1);
    if ((r2 - rect.r1 + 1) * (c2 - rect.c1 + 1) > 5000) {
      structural = true;
      return;
    }
    for (let r = rect.r1; r <= r2; r++) for (let c = rect.c1; c <= c2; c++) add(tab.id, key(r, c));
  };

  for (const op of ops) {
    const tab = getTab(doc, (op as { tab?: string }).tab ?? '') ?? activeTab(doc);
    switch (op.k) {
      case 'set': {
        const p = parseKey(op.a1);
        if (!p) break;
        writeCell(doc, tab, p, op.f, op.v, op.s, (r, c) => add(tab.id, key(r, c)));
        break;
      }
      case 'fill': {
        const rect = rectOf(op.from, op.to);
        if (!rect) break;
        ensureBounds(tab, rect);
        for (let r = rect.r1; r <= rect.r2; r++) {
          for (let c = rect.c1; c <= rect.c2; c++) {
            writeCell(doc, tab, { r, c }, op.f, op.v, op.s, (rr, cc) => add(tab.id, key(rr, cc)));
          }
        }
        break;
      }
      case 'clear': {
        const rect = rectOf(op.from, op.to ?? op.from);
        if (!rect) break;
        const what = op.what ?? 'all';
        for (let r = rect.r1; r <= Math.min(rect.r2, tab.rows - 1); r++) {
          for (let c = rect.c1; c <= Math.min(rect.c2, tab.cols - 1); c++) {
            const k = key(r, c);
            const cell = tab.cells[k];
            if (!cell) continue;
            if (what !== 'format') {
              delete cell.f;
              delete cell.v;
            }
            if (what !== 'content') delete cell.s;
            setCell(tab, r, c, cell.f === undefined && cell.v === undefined && cell.s === undefined ? undefined : cell);
            add(tab.id, k);
          }
        }
        break;
      }
      case 'style': {
        const rect = rectOf(op.from, op.to ?? op.from);
        if (!rect) break;
        for (let r = rect.r1; r <= Math.min(rect.r2, tab.rows - 1); r++) {
          for (let c = rect.c1; c <= Math.min(rect.c2, tab.cols - 1); c++) {
            const k = key(r, c);
            const cell = tab.cells[k] ?? {};
            cell.s = { ...(cell.s ?? {}), ...op.s };
            tab.cells[k] = cell;
            add(tab.id, k);
          }
        }
        break;
      }
      case 'paste': {
        const p = parseKey(op.to);
        if (!p) break;
        const rows = op.rows.slice(0, CLIP_LIMIT);
        let maxC = 0;
        for (const row of rows) maxC = Math.max(maxC, row.length);
        const rect = { r1: p.r, c1: p.c, r2: p.r + rows.length - 1, c2: p.c + maxC - 1 };
        ensureBounds(tab, rect);
        rows.forEach((row, dr) => {
          row.forEach((val, dc) => {
            const r = p.r + dr;
            const c = p.c + dc;
            const k = key(r, c);
            const prev = tab.cells[k];
            const cell: Cell = { s: prev?.s };
            if (typeof val === 'string' && val.startsWith('=')) cell.f = val;
            else if (val !== null && val !== undefined) cell.v = val;
            setCell(tab, r, c, cell);
            add(tab.id, k);
          });
        });
        break;
      }
      case 'row-ins':
      case 'row-del': {
        const count = op.k === 'row-ins' ? Math.max(1, op.count) : -Math.max(1, op.count);
        remapCells(tab, 'r', op.at, count);
        remapSizes(tab, 'r', op.at, count);
        shiftAllFormulas(doc, 'r', op.at, count);
        tab.rows = Math.max(1, tab.rows + count);
        structural = true;
        break;
      }
      case 'col-ins':
      case 'col-del': {
        const count = op.k === 'col-ins' ? Math.max(1, op.count) : -Math.max(1, op.count);
        remapCells(tab, 'c', op.at, count);
        remapSizes(tab, 'c', op.at, count);
        shiftAllFormulas(doc, 'c', op.at, count);
        tab.cols = Math.max(1, tab.cols + count);
        structural = true;
        break;
      }
      case 'dim': {
        const map = op.axis === 'w' ? tab.widths : tab.heights;
        map[String(op.at)] = Math.min(600, Math.max(12, Math.round(op.size)));
        break;
      }
      case 'freeze':
        tab.frozen = { r: Math.max(0, op.r), c: Math.max(0, op.c) };
        structural = true;
        break;
      case 'merge': {
        const rect = rectOf(op.from, op.to);
        if (!rect || (rect.r1 === rect.r2 && rect.c1 === rect.c2)) break;
        tab.merges = tab.merges.filter((m) => !overlaps(parseRangeText(m), rect));
        for (let r = rect.r1; r <= rect.r2; r++) {
          for (let c = rect.c1; c <= rect.c2; c++) {
            if (r === rect.r1 && c === rect.c1) continue;
            const k = key(r, c);
            const cell = tab.cells[k];
            if (cell) {
              delete cell.f;
              delete cell.v;
              setCell(tab, r, c, cell.s ? cell : undefined);
            }
          }
        }
        tab.merges.push(`${op.from}:${op.to}`);
        addRect(tab, rect);
        break;
      }
      case 'unmerge': {
        const rect = parseRangeText(op.from);
        if (!rect) break;
        tab.merges = tab.merges.filter((m) => !overlaps(parseRangeText(m), rect));
        break;
      }
      case 'tab-add': {
        const tab2 = newTab(uniqueName(doc, op.name));
        doc.tabs.push(tab2);
        doc.active = tab2.id;
        structural = true;
        break;
      }
      case 'tab-rename': {
        const name = uniqueName(doc, op.name, tab.name);
        renameRefs(doc, tab.name, name);
        tab.name = name;
        structural = true;
        break;
      }
      case 'tab-del': {
        if (doc.tabs.length <= 1) break;
        doc.tabs = doc.tabs.filter((t) => t.id !== tab.id);
        if (doc.active === tab.id) doc.active = doc.tabs[0].id;
        structural = true;
        break;
      }
      case 'tab-move': {
        const from = doc.tabs.findIndex((t) => t.id === tab.id);
        if (from < 0) break;
        const [moved] = doc.tabs.splice(from, 1);
        doc.tabs.splice(Math.max(0, Math.min(doc.tabs.length, op.to)), 0, moved);
        structural = true;
        break;
      }
      case 'grow': {
        if (op.rows) tab.rows = Math.min(MAX_ROWS, Math.max(tab.rows, op.rows));
        if (op.cols) tab.cols = Math.min(MAX_COLS, Math.max(tab.cols, op.cols));
        structural = true;
        break;
      }
      case 'active':
        if (getTab(doc, op.tab)) doc.active = op.tab;
        break;
    }
  }

  return {
    structural,
    changed: [...touched.entries()].map(([tab, keys]) => ({ tab, keys: [...keys] })),
  };
}

function writeCell(
  doc: SheetDoc,
  tab: SheetTab,
  p: { r: number; c: number },
  f: string | null | undefined,
  v: Value | null | undefined,
  s: CellStyle | null | undefined,
  mark: (r: number, c: number) => void,
): void {
  if (p.r >= tab.rows || p.c >= tab.cols) {
    tab.rows = Math.min(MAX_ROWS, p.r + 1);
    tab.cols = Math.min(MAX_COLS, p.c + 1);
  }
  const k = key(p.r, p.c);
  const prev = tab.cells[k] ?? {};
  const cell: Cell = { s: prev.s, f: prev.f, v: prev.v };
  if (f !== undefined) {
    if (f === null || f === '') delete cell.f;
    else cell.f = f.slice(0, 8000);
  }
  // A literal replaces the formula; an explicit null clears the content. A value
  // sent next to a formula is only the cached result, so the formula survives.
  const setsFormula = f !== undefined && f !== null && f !== '';
  if (v !== undefined) {
    if (v === null || v === '') delete cell.v;
    else cell.v = v;
    if (!setsFormula) delete cell.f;
  }
  if (s !== undefined) {
    if (s === null) delete cell.s;
    else cell.s = { ...(prev.s ?? {}), ...s };
  }
  setCell(tab, p.r, p.c, cell);
  mark(p.r, p.c);
  void doc;
}

function rectOf(from: string, to?: string): Rect | null {
  const rect = parseRangeText(to ? `${from}:${to}` : from);
  return rect;
}

function overlaps(a: Rect | null, b: Rect | null): boolean {
  if (!a || !b) return false;
  return !(a.r2 < b.r1 || b.r2 < a.r1 || a.c2 < b.c1 || b.c2 < a.c1);
}

function uniqueName(doc: SheetDoc, name: string, keep?: string): string {
  const base = (name || 'Sheet').trim().slice(0, 40) || 'Sheet';
  if (!doc.tabs.some((t) => t.name === base && t.name !== keep)) return base;
  let i = 2;
  while (doc.tabs.some((t) => t.name === `${base}${i}` && t.name !== keep)) i++;
  return `${base}${i}`;
}

export function cellCount(doc: SheetDoc): number {
  return doc.tabs.reduce((n, t) => n + Object.keys(t.cells).length, 0);
}
