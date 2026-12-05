import { Calculator } from './formula/engine.js';
import { applyOps, getTab, normalizeDoc, type Op, type SheetDoc } from './doc.js';
import { addRevision, getSheet, readDoc, revisionDoc, saveSheet } from './store.js';
import { broadcast, broadcastOps } from './live.js';

export interface Actor {
  authorId: number;
  clientId: string;
  name: string;
}

export interface AppliedCell {
  tab: string;
  a1: string;
  f?: string;
  v?: unknown;
}

export interface ApplyOutcome {
  ok: boolean;
  rev: number;
  stale?: boolean;
  revision?: boolean;
  values?: AppliedCell[];
  structural?: boolean;
  error?: string;
}

const VALUE_LIMIT = 4000;

/**
 * Server-side authority: apply the ops, recalculate, persist, then tell every
 * other viewer of the sheet. Clients already showed the edit optimistically, so
 * the returned values are what corrects any drift between the two engines.
 */
export function applyToSheet(
  id: string,
  ops: Op[],
  actor: Actor,
  opts: { baseRev?: number; source?: 'auto' | 'manual' | 'restore'; label?: string } = {},
): ApplyOutcome {
  const row = getSheet(id);
  if (!row) return { ok: false, rev: 0, error: '表格不存在' };
  const doc = readDoc(id);
  if (!doc) return { ok: false, rev: row.rev, error: '表格数据损坏' };

  let result;
  try {
    result = applyOps(doc, ops);
  } catch (e) {
    return { ok: false, rev: row.rev, error: e instanceof Error ? e.message : '操作被拒绝' };
  }

  recalc(doc, result.structural ? undefined : result.changed);
  const saved = saveSheet(id, doc, {
    authorId: actor.authorId,
    baseRev: opts.baseRev ?? row.rev,
    source: opts.source ?? 'auto',
    label: opts.label,
  });

  broadcastOps(id, ops, saved.rev, { clientId: actor.clientId, name: actor.name });
  if (saved.revision) {
    broadcast(id, { t: 'revision', rev: saved.rev, label: opts.label ?? '', source: opts.source ?? 'auto' });
  }

  return {
    ok: true,
    rev: saved.rev,
    stale: saved.stale,
    revision: saved.revision,
    structural: result.structural,
    values: collectValues(doc, result.changed),
  };
}

function recalc(doc: SheetDoc, changed?: { tab: string; keys: string[] }[]): void {
  const calc = new Calculator(doc);
  if (!changed || !changed.length) {
    calc.recomputeAll();
    return;
  }
  // A full pass is cheap relative to getting an edge case wrong, so the
  // incremental path only kicks in for plain cell edits.
  const formulas = doc.tabs.reduce((n, t) => n + Object.values(t.cells).filter((c) => c.f).length, 0);
  if (formulas > 4000) {
    for (const group of changed) {
      const tab = getTab(doc, group.tab);
      if (tab) calc.touch(tab.id, group.keys);
    }
    return;
  }
  calc.recomputeAll();
}

function collectValues(doc: SheetDoc, changed: { tab: string; keys: string[] }[]): AppliedCell[] {
  const out: AppliedCell[] = [];
  for (const group of changed) {
    const tab = getTab(doc, group.tab);
    if (!tab) continue;
    for (const k of group.keys) {
      if (out.length >= VALUE_LIMIT) return out;
      const cell = tab.cells[k];
      if (!cell) {
        out.push({ tab: tab.id, a1: k, v: null });
        continue;
      }
      out.push({ tab: tab.id, a1: k, f: cell.f, v: cell.v ?? null });
    }
  }
  return out;
}

export function snapshotSheet(id: string, actor: Actor, label: string): { ok: boolean; rev: number; error?: string } {
  const doc = readDoc(id);
  if (!doc) return { ok: false, rev: 0, error: '表格不存在' };
  const row = getSheet(id);
  if (!row) return { ok: false, rev: 0, error: '表格不存在' };
  addRevision(id, doc, actor.authorId, 'manual', label.trim().slice(0, 120) || '手动保存');
  broadcast(id, { t: 'revision', rev: row.rev, label, source: 'manual' });
  return { ok: true, rev: row.rev };
}

export function restoreSheet(id: string, rev: number, actor: Actor): ApplyOutcome {
  const doc = readDoc(id);
  const target = revisionDoc(id, rev);
  if (!doc || !target) return { ok: false, rev: 0, error: '版本不存在' };
  const restored = normalizeDoc(target);
  recalc(restored);
  const row = getSheet(id);
  if (!row) return { ok: false, rev: 0, error: '表格不存在' };
  const saved = saveSheet(id, restored, { authorId: actor.authorId, source: 'restore', label: `回滚到 v${rev}` });
  // The whole doc changed, so viewers need a reload rather than a patch.
  broadcast(id, { t: 'snapshot', rev: saved.rev, reason: `restore:v${rev}` });
  return { ok: true, rev: saved.rev, revision: true };
}

export function docOf(id: string): SheetDoc | null {
  return readDoc(id);
}

export function versionDoc(id: string, rev: number): SheetDoc | null {
  return revisionDoc(id, rev);
}
