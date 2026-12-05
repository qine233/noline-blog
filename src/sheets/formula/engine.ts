import { key, parseKey } from '../a1.js';
import { walk, parseFormulaSafe, type Node } from './parse.js';
import { bool, compare, arith, err, isError, num, text, unwrapScalar, ERR, type Value } from './types.js';
import { LAZY, callFunction, lazyCall, type FunctionCtx } from './functions.js';

export interface CalcCell {
  f?: string;
  v?: Value;
  s?: unknown;
}

export interface CalcTab {
  id: string;
  name: string;
  rows: number;
  cols: number;
  cells: Record<string, CalcCell>;
}

export interface CalcWorkbook {
  tabs: CalcTab[];
}

interface Edge {
  tabId: string;
  r1: number;
  c1: number;
  r2: number;
  c2: number;
  open?: 'col' | 'row';
}

const astCache = new Map<string, Node | null>();
const MAX_RANGE_CELLS = 300000;
const EXACT_INDEX_LIMIT = 20000;

function astOf(formula: string): Node | null {
  if (astCache.has(formula)) return astCache.get(formula)!;
  const { node } = parseFormulaSafe(formula);
  if (astCache.size < 50000) astCache.set(formula, node ?? null);
  return node ?? null;
}

/**
 * Incremental calculator. Edits invalidate their transitive dependents and
 * evaluation is memoised per pass, so recursion resolves recalculation order
 * without a topological sort, and a cycle surfaces as #CYCLE!.
 */
export class Calculator {
  private values = new Map<string, Value>();
  private computing = new Set<string>();
  private dependents = new Map<string, Set<string>>();
  private edges = new Map<string, Edge[]>();
  private rects = new Map<string, Set<string>>();
  private rangeCache = new Map<string, Value[][]>();
  private now = new Date();
  private at: { tabId: string; r: number; c: number } = { tabId: '', r: 0, c: 0 };

  constructor(private book: CalcWorkbook) {}

  private tabById(id: string): CalcTab | undefined {
    return this.book.tabs.find((t) => t.id === id || t.name === id);
  }

  private resolve(ref: string | undefined, home: CalcTab): CalcTab | undefined {
    return ref ? this.tabById(ref) : home;
  }

  private idOf(tabId: string, r: number, c: number): string {
    return `${tabId}:${key(r, c)}`;
  }

  reset(): void {
    this.values.clear();
    this.dependents.clear();
    this.edges.clear();
    this.rects.clear();
    this.rangeCache.clear();
  }

  recomputeAll(): void {
    this.reset();
    this.now = new Date();
    for (const tab of this.book.tabs) {
      for (const [k, cell] of Object.entries(tab.cells)) {
        if (!cell.f) continue;
        const p = parseKey(k);
        if (!p) continue;
        const v = this.evalCell(tab.id, p.r, p.c);
        if (cell.v !== v) cell.v = v;
      }
    }
  }

  touch(tabId: string, keys: string[]): void {
    this.rangeCache.clear();
    this.now = new Date();
    const tab = this.tabById(tabId);
    if (!tab) return;
    if (!this.dependents.size && !this.rects.size) {
      this.recomputeAll();
      return;
    }
    const dirty = new Set<string>();
    const collect = (id: string) => {
      for (const dep of this.dependentsOf(id)) {
        if (dirty.has(dep)) continue;
        dirty.add(dep);
        this.values.delete(dep);
        collect(dep);
      }
    };
    for (const k of keys) {
      const p = parseKey(k);
      if (!p) continue;
      const id = this.idOf(tabId, p.r, p.c);
      this.values.delete(id);
      collect(id);
    }
    for (const id of dirty) {
      const split = id.indexOf(':');
      const t = this.tabById(id.slice(0, split));
      const p = parseKey(id.slice(split + 1));
      if (!t || !p) continue;
      const cell = t.cells[key(p.r, p.c)];
      if (!cell?.f) continue;
      const v = this.evalCell(t.id, p.r, p.c);
      if (cell.v !== v) cell.v = v;
    }
  }

  private dependentsOf(id: string): string[] {
    const split = id.indexOf(':');
    const tabId = id.slice(0, split);
    const p = parseKey(id.slice(split + 1));
    const hits = new Set<string>(this.dependents.get(id) ?? []);
    if (!p) return [...hits];
    for (const [ownerId, edges] of this.edges) {
      if (ownerId === id) continue;
      for (const e of edges) {
        if (e.tabId !== tabId) continue;
        const r = e.open === 'col' ? p.r : e.r1;
        const rr = e.open === 'col' ? p.r : e.r2;
        const c = e.open === 'row' ? p.c : e.c1;
        const cc = e.open === 'row' ? p.c : e.c2;
        if (p.r >= Math.min(r, rr) && p.r <= Math.max(r, rr) && p.c >= Math.min(c, cc) && p.c <= Math.max(c, cc)) {
          hits.add(ownerId);
          break;
        }
      }
    }
    return [...hits];
  }

  private index(id: string, edges: Edge[]): void {
    this.edges.set(id, edges);
    for (const e of edges) {
      const owner = this.tabById(e.tabId);
      const r2 = e.open === 'col' || e.r2 < e.r1 ? (owner?.rows ?? e.r1) - 1 : e.r2;
      const c2 = e.open === 'row' || e.c2 < e.c1 ? (owner?.cols ?? e.c1) - 1 : e.c2;
      const r1 = e.open === 'row' ? e.r1 : Math.min(e.r1, r2);
      const c1 = e.open === 'col' ? e.c1 : Math.min(e.c1, c2);
      const area = (Math.abs(r2 - r1) + 1) * (Math.abs(c2 - c1) + 1);
      const bounded = !e.open && area <= EXACT_INDEX_LIMIT;
      if (!bounded) continue;
      for (let r = Math.min(r1, r2); r <= Math.max(r1, r2); r++) {
        for (let c = Math.min(c1, c2); c <= Math.max(c1, c2); c++) {
          const dep = this.idOf(e.tabId, r, c);
          if (!this.dependents.has(dep)) this.dependents.set(dep, new Set());
          this.dependents.get(dep)!.add(id);
        }
      }
      void this.rects;
    }
  }

  private edgesOf(formula: string, home: CalcTab, at: { r: number; c: number }): Edge[] {
    const node = astOf(formula);
    if (!node) return [];
    const out: Edge[] = [];
    walk(node, (n) => {
      if (n.k === 'ref') {
        const tab = this.resolve(n.sheet, home);
        if (tab) out.push({ tabId: tab.id, r1: n.r, c1: n.c, r2: n.r, c2: n.c });
      } else if (n.k === 'range') {
        const tab = this.resolve(n.sheet, home);
        if (tab) out.push({ tabId: tab.id, r1: n.r1, c1: n.c1, r2: n.r2, c2: n.c2, open: n.open });
      }
    });
    void at;
    return out;
  }

  private evalCell(tabId: string, r: number, c: number): Value {
    const id = this.idOf(tabId, r, c);
    const cached = this.values.get(id);
    if (cached !== undefined) return cached;
    if (this.computing.has(id)) return err(ERR.CYCLE);
    const tab = this.tabById(tabId);
    const cell = tab?.cells[key(r, c)];
    if (!tab || !cell) return null;
    if (!cell.f) return cell.v ?? null;

    this.computing.add(id);
    const outer = this.at;
    this.at = { tabId, r, c };
    const value = this.eval(astOf(cell.f) ?? null, tab, r, c);
    this.at = outer;
    this.computing.delete(id);
    this.values.set(id, value);
    if (cell.f) this.index(id, this.edgesOf(cell.f, tab, { r, c }));
    return value;
  }

  private ctx(): FunctionCtx {
    return {
      cell: (tabId, rr, cc) => this.readCell(tabId, rr, cc),
      currentTabId: () => this.at.tabId,
      now: () => this.now,
      eval: (node, tabId, rr, cc) => {
        const outer = this.at;
        this.at = { tabId, r: rr, c: cc };
        const v = this.eval(node, this.tabById(tabId) ?? this.book.tabs[0], rr, cc);
        this.at = outer;
        return v;
      },
    };
  }

  private readCell(tabId: string, r: number, c: number): Value {
    const tab = this.tabById(tabId);
    if (!tab) return err(ERR.REF);
    if (r < 0 || c < 0 || r >= tab.rows || c >= tab.cols) return err(ERR.REF);
    const cell = tab.cells[key(r, c)];
    if (!cell) return null;
    if (cell.f) return this.evalCell(tab.id, r, c);
    return cell.v ?? null;
  }

  private readRange(tabId: string, r1: number, c1: number, r2: number, c2: number): Value[][] | Value {
    const tab = this.tabById(tabId);
    if (!tab) return err(ERR.REF);
    const ck = `${tabId}:${r1},${c1},${r2},${c2}`;
    const hit = this.rangeCache.get(ck);
    if (hit) return hit;
    const hiR = Math.min(r2, tab.rows - 1);
    const hiC = Math.min(c2, tab.cols - 1);
    const rows = hiR - r1 + 1;
    const cols = hiC - c1 + 1;
    if (rows <= 0 || cols <= 0 || rows * cols > MAX_RANGE_CELLS) return err(ERR.REF);
    const out: Value[][] = [];
    for (let r = r1; r <= hiR; r++) {
      const row: Value[] = [];
      for (let c = c1; c <= hiC; c++) row.push(this.readCell(tabId, r, c));
      out.push(row);
    }
    this.rangeCache.set(ck, out);
    return out;
  }

  private materialise(node: Node, tab: CalcTab, r: number, c: number): Value[][] | Value {
    if (node.k !== 'range') {
      const v = this.eval(node, tab, r, c);
      return [[v]];
    }
    const t = this.resolve(node.sheet, tab);
    if (!t) return err(ERR.REF);
    const r2 = node.open === 'col' || node.r2 < node.r1 ? t.rows - 1 : node.r2;
    const c2 = node.open === 'row' || node.c2 < node.c1 ? t.cols - 1 : node.c2;
    return this.readRange(t.id, Math.min(node.r1, r2), Math.min(node.c1, c2), r2, c2);
  }

  private eval(node: Node | null, tab: CalcTab, r: number, c: number): Value {
    if (!node) return err(ERR.ERROR);
    switch (node.k) {
      case 'num':
      case 'str':
      case 'bool':
        return node.v;
      case 'err':
        return err(node.v);
      case 'ref': {
        const t = this.resolve(node.sheet, tab);
        if (!t) return err(ERR.REF);
        return this.readCell(t.id, node.r, node.c);
      }
      case 'range': {
        // Binary operators over a range use implicit intersection, like Excel.
        const rows = this.materialise(node, tab, r, c);
        if (!Array.isArray(rows)) return rows;
        if (rows.length === 1 && rows[0].length === 1) return rows[0][0];
        const self = this.nearestCell(rows, r, c);
        return self ?? err(ERR.VALUE);
      }
      case 'un': {
        const x = this.eval(node.x, tab, r, c);
        if (isError(x)) return x;
        if (node.op === '-') {
          const n = num(x);
          return isError(n) ? n : -n;
        }
        return x;
      }
      case 'pct': {
        const x = this.eval(node.x, tab, r, c);
        if (isError(x)) return x;
        const n = num(x);
        return isError(n) ? n : n / 100;
      }
      case 'bin': {
        const l = unwrapScalar(this.eval(node.l, tab, r, c));
        const rr = unwrapScalar(this.eval(node.r, tab, r, c));
        if (isCompareOp(node.op)) return compare(node.op, l, rr);
        if (isError(l)) return l;
        if (isError(rr)) return rr;
        if (node.op === '&') {
          const a = text(l);
          const b = text(rr);
          return isError(a) || isError(b) ? (isError(a) ? a : b) : String(a) + String(b);
        }
        return arith(node.op, l, rr);
      }
      case 'array':
        return { rng: node.rows.map((row) => row.map((n) => this.eval(n, tab, r, c))) } as unknown as Value;
      case 'call': {
        if (LAZY.has(node.name)) {
          const out = lazyCall(node.name, node.args, this.ctx(), tab.id, r, c);
          if (out !== undefined) return out;
        }
        const fn = callFunction(node.name);
        if (!fn) return err(ERR.NAME);
        const args = node.args.map((a) => {
          if (a.k === 'range' || a.k === 'array') return this.materialise(a, tab, r, c) as never;
          return this.eval(a, tab, r, c) as never;
        });
        try {
          return fn(args, this.ctx());
        } catch (e) {
          return isError(e) ? e : err(ERR.VALUE);
        }
      }
      case 'name': {
        const up = node.v.toUpperCase();
        if (up === 'TRUE') return bool(true);
        if (up === 'FALSE') return bool(false);
        return err(ERR.NAME);
      }
      default:
        return err(ERR.VALUE);
    }
  }

  private nearestCell(rows: Value[][], r: number, c: number): Value | null {
    if (!rows.length) return null;
    if (rows.length === 1) return rows[0].length === 1 ? rows[0][0] : (rows[0] as unknown as Value);
    if (rows[0].length === 1) return rows.map((x) => x[0])[Math.min(r, rows.length - 1)];
    void c;
    return rows[0][0];
  }
}

function isCompareOp(op: string): boolean {
  return op === '=' || op === '<>' || op === '>' || op === '<' || op === '>=' || op === '<=';
}
