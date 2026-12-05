import { key, parseKey } from './a1.js';
import { formatValue } from './format.js';
import type { SheetDoc, SheetTab } from './doc.js';
import type { Value } from './formula/types.js';

export interface CellChange {
  tab: string;
  a1: string;
  kind: 'add' | 'del' | 'chg';
  before: string;
  after: string;
  beforeF?: string;
  afterF?: string;
}

export interface DocDiff {
  cells: CellChange[];
  tabs: { name: string; kind: 'add' | 'del' }[];
  structural: string[];
  counts: { add: number; del: number; chg: number };
  truncated: boolean;
}

const DIFF_LIMIT = 500;

function display(cell?: { f?: string; v?: Value; s?: unknown }): string {
  if (!cell) return '';
  if (cell.f) return cell.f;
  return formatValue(cell.v ?? null);
}

export function diffDocs(from: SheetDoc, to: SheetDoc): DocDiff {
  const cells: CellChange[] = [];
  const structural: string[] = [];
  const counts = { add: 0, del: 0, chg: 0 };
  let truncated = false;

  const fromTabs = new Map(from.tabs.map((t) => [t.id, t]));
  const toTabs = new Map(to.tabs.map((t) => [t.id, t]));
  const tabs: DocDiff['tabs'] = [];
  for (const [id, t] of toTabs) if (!fromTabs.has(id)) tabs.push({ name: t.name, kind: 'add' });
  for (const [id, t] of fromTabs) if (!toTabs.has(id)) tabs.push({ name: t.name, kind: 'del' });

  for (const [id, before] of fromTabs) {
    const after = toTabs.get(id);
    if (!after) continue;
    if (before.name !== after.name) structural.push(`标签重命名：${before.name} → ${after.name}`);
    if (before.rows !== after.rows) structural.push(`${after.name} 行数 ${before.rows} → ${after.rows}`);
    if (before.cols !== after.cols) structural.push(`${after.name} 列数 ${before.cols} → ${after.cols}`);
    if (before.frozen.r !== after.frozen.r || before.frozen.c !== after.frozen.c) {
      structural.push(`${after.name} 冻结窗格变更`);
    }
    if (before.merges.length !== after.merges.length) {
      structural.push(`${after.name} 合并单元格 ${before.merges.length} → ${after.merges.length} 处`);
    }
    const allKeys = new Set([...Object.keys(before.cells), ...Object.keys(after.cells)]);
    for (const k of [...allKeys].sort(orderKeys)) {
      const a = before.cells[k];
      const b = after.cells[k];
      const same = (a?.f ?? '') === (b?.f ?? '') && JSON.stringify(a?.v ?? null) === JSON.stringify(b?.v ?? null);
      if (same && JSON.stringify(a?.s ?? {}) === JSON.stringify(b?.s ?? {})) continue;
      if (cells.length >= DIFF_LIMIT) {
        truncated = true;
        break;
      }
      const kind: CellChange['kind'] = !a ? 'add' : !b ? 'del' : 'chg';
      counts[kind]++;
      cells.push({
        tab: after.name,
        a1: k,
        kind,
        before: display(a),
        after: display(b),
        beforeF: a?.f,
        afterF: b?.f,
      });
    }
    if (truncated) break;
  }

  return { cells, tabs, structural, counts, truncated };
}

function orderKeys(a: string, b: string): number {
  const pa = parseKey(a);
  const pb = parseKey(b);
  if (!pa || !pb) return a.localeCompare(b);
  return pa.c - pb.c || pa.r - pb.r;
}

/** Cells a version touched, used for the "本版本改动" badge in the timeline. */
export function changedKeys(tab: SheetTab, prev?: SheetTab): string[] {
  if (!prev) return Object.keys(tab.cells);
  const out: string[] = [];
  for (const k of new Set([...Object.keys(tab.cells), ...Object.keys(prev.cells)])) {
    const a = prev.cells[k];
    const b = tab.cells[k];
    if (JSON.stringify(a) !== JSON.stringify(b)) out.push(k);
  }
  return out;
}

export function keyOf(r: number, c: number): string {
  return key(r, c);
}
