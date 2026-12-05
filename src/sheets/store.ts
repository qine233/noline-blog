import { gzipSync, gunzipSync } from 'node:zlib';
import { randomBytes } from 'node:crypto';
import { db } from '../db.js';
import { cellCount, createDoc, normalizeDoc, type SheetDoc } from './doc.js';
import { Calculator } from './formula/engine.js';

db.exec(`
CREATE TABLE IF NOT EXISTS sheets (
  id         TEXT PRIMARY KEY,
  title      TEXT NOT NULL,
  owner_id   INTEGER NOT NULL,
  data       BLOB NOT NULL,
  summary    TEXT NOT NULL DEFAULT '',
  rev        INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS sheet_revisions (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  sheet_id   TEXT NOT NULL REFERENCES sheets(id) ON DELETE CASCADE,
  rev        INTEGER NOT NULL,
  label      TEXT NOT NULL DEFAULT '',
  source     TEXT NOT NULL DEFAULT 'auto',
  author_id  INTEGER,
  data       BLOB NOT NULL,
  cells      INTEGER NOT NULL DEFAULT 0,
  bytes      INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (sheet_id, rev)
);

CREATE INDEX IF NOT EXISTS idx_sheets_owner ON sheets(owner_id, deleted_at);
CREATE INDEX IF NOT EXISTS idx_revisions_sheet ON sheet_revisions(sheet_id, rev DESC);
`);

// Sheets created before visibility existed are private.
{
  const cols = (db.prepare('PRAGMA table_info(sheets)').all() as { name: string }[]).map((c) => c.name);
  if (!cols.includes('visibility')) {
    db.exec("ALTER TABLE sheets ADD COLUMN visibility TEXT NOT NULL DEFAULT 'private'");
  }
}

export type Visibility = 'private' | 'public';

export interface SheetRow {
  id: string;
  title: string;
  owner_id: number;
  rev: number;
  summary: string;
  visibility: Visibility;
  created_at: string;
  updated_at: string;
}

export interface RevisionRow {
  id: number;
  rev: number;
  label: string;
  source: string;
  author_id: number | null;
  author: string | null;
  cells: number;
  bytes: number;
  created_at: string;
}

export interface SheetSummary extends SheetRow {
  tabs: { name: string; cells: number }[];
  cells: number;
}

function encode(doc: SheetDoc): Buffer {
  return gzipSync(Buffer.from(JSON.stringify(doc), 'utf8'), { level: 9 });
}

function decode(blob: unknown): SheetDoc {
  const buf = Buffer.isBuffer(blob) ? blob : Buffer.from(blob as Uint8Array);
  try {
    return normalizeDoc(JSON.parse(gunzipSync(buf).toString('utf8')));
  } catch {
    return createDoc();
  }
}

function summarize(doc: SheetDoc): string {
  return JSON.stringify({
    cells: cellCount(doc),
    tabs: doc.tabs.map((t) => ({ name: t.name, cells: Object.keys(t.cells).length })),
  });
}

export function newSheetId(): string {
  return `s${Date.now().toString(36)}${randomBytes(3).toString('hex')}`;
}

export function createSheet(
  title: string,
  ownerId: number,
  doc?: SheetDoc,
  visibility: Visibility = 'private',
): string {
  const id = newSheetId();
  const body = doc ?? createDoc();
  new Calculator(body).recomputeAll();
  db.prepare(
    'INSERT INTO sheets (id, title, owner_id, data, summary, rev, visibility) VALUES (?, ?, ?, ?, ?, 1, ?)',
  ).run(id, title || '未命名表格', ownerId, encode(body), summarize(body), visibility);
  addRevision(id, body, ownerId, 'import', '初始版本');
  return id;
}

export function getSheet(id: string): SheetRow | undefined {
  return db
    .prepare('SELECT * FROM sheets WHERE id = ? AND deleted_at IS NULL')
    .get(id) as unknown as SheetRow | undefined;
}

export function readDoc(id: string): SheetDoc | null {
  const row = db.prepare('SELECT data FROM sheets WHERE id = ?').get(id) as
    | { data: unknown }
    | undefined;
  return row ? decode(row.data) : null;
}

export interface SaveResult {
  rev: number;
  stale: boolean;
  revision: boolean;
}

export interface SaveOptions {
  authorId: number;
  source?: 'auto' | 'manual' | 'restore' | 'import';
  label?: string;
  baseRev?: number;
}

/**
 * Auto snapshots are throttled so a burst of keystrokes becomes one version;
 * manual snapshots always land.
 */
let lastAutoAt = new Map<string, number>();
const AUTO_INTERVAL_MS = 90_000;
const KEEP_AUTO_REVISIONS = 150;

export function saveSheet(id: string, doc: SheetDoc, opts: SaveOptions): SaveResult {
  const before = getSheet(id);
  if (!before) return { rev: 0, stale: true, revision: false };
  const nextRev = before.rev + 1;
  db.prepare(
    "UPDATE sheets SET data = ?, summary = ?, rev = ?, updated_at = datetime('now') WHERE id = ?",
  ).run(encode(doc), summarize(doc), nextRev, id);

  const source = opts.source ?? 'auto';
  const now = Date.now();
  const last = lastAutoAt.get(id) ?? 0;
  const due = source !== 'auto' || now - last >= AUTO_INTERVAL_MS;
  if (due) {
    addRevision(id, doc, opts.authorId, source, opts.label ?? '');
    lastAutoAt.set(id, now);
    pruneRevisions(id);
  }
  return { rev: nextRev, stale: (opts.baseRev ?? nextRev) < before.rev, revision: due };
}

export function addRevision(
  id: string,
  doc: SheetDoc,
  authorId: number | null,
  source: string,
  label: string,
): void {
  const rev = (db.prepare('SELECT rev FROM sheets WHERE id = ?').get(id) as { rev: number } | undefined)
    ?.rev ?? 1;
  const blob = encode(doc);
  db.prepare(
    `INSERT INTO sheet_revisions (sheet_id, rev, label, source, author_id, data, cells, bytes)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(sheet_id, rev) DO UPDATE SET label = excluded.label, data = excluded.data,
       cells = excluded.cells, bytes = excluded.bytes, author_id = excluded.author_id`,
  ).run(id, rev, label, source, authorId, blob, cellCount(doc), blob.length);
}

function pruneRevisions(id: string): void {
  const keep = db
    .prepare(
      `SELECT id FROM sheet_revisions WHERE sheet_id = ? AND (source <> 'auto' OR label <> '')
       ORDER BY rev DESC`,
    )
    .all(id) as { id: number }[];
  const pinned = new Set(keep.map((r) => r.id));
  const autos = db
    .prepare(
      `SELECT id FROM sheet_revisions WHERE sheet_id = ? AND source = 'auto' AND label = ''
       ORDER BY rev DESC`,
    )
    .all(id) as { id: number }[];
  const drop = autos.filter((r, i) => i >= KEEP_AUTO_REVISIONS && !pinned.has(r.id));
  if (!drop.length) return;
  const del = db.prepare('DELETE FROM sheet_revisions WHERE id = ?');
  for (const r of drop) del.run(r.id);
}

export function listRevisions(id: string, limit = 120): RevisionRow[] {
  return db
    .prepare(
      `SELECT r.id, r.rev, r.label, r.source, r.author_id, r.cells, r.bytes, r.created_at,
              u.username AS author
       FROM sheet_revisions r LEFT JOIN users u ON u.id = r.author_id
       WHERE r.sheet_id = ?
       ORDER BY r.rev DESC LIMIT ?`,
    )
    .all(id, limit) as unknown as RevisionRow[];
}

export function revisionDoc(id: string, rev: number): SheetDoc | null {
  const row = db.prepare('SELECT data FROM sheet_revisions WHERE sheet_id = ? AND rev = ?').get(id, rev) as
    | { data: unknown }
    | undefined;
  return row ? decode(row.data) : null;
}

export function revisionCount(id: string): number {
  return (
    db.prepare('SELECT COUNT(*) AS c FROM sheet_revisions WHERE sheet_id = ?').get(id) as { c: number }
  ).c;
}

export function renameSheet(id: string, title: string): void {
  db.prepare("UPDATE sheets SET title = ?, updated_at = datetime('now') WHERE id = ?").run(
    title.slice(0, 120) || '未命名表格',
    id,
  );
}

export function trashSheet(id: string): void {
  db.prepare("UPDATE sheets SET deleted_at = datetime('now') WHERE id = ?").run(id);
}

export function setSheetVisibility(id: string, visibility: Visibility): void {
  db.prepare(
    "UPDATE sheets SET visibility = ?, updated_at = datetime('now') WHERE id = ?",
  ).run(visibility, id);
}

export function deleteSheetPermanently(id: string): void {
  db.prepare('DELETE FROM sheet_revisions WHERE sheet_id = ?').run(id);
  db.prepare('DELETE FROM sheets WHERE id = ?').run(id);
}

export function listSheets(ownerId?: number, q?: string): SheetSummary[] {
  const where: string[] = ['deleted_at IS NULL'];
  const params: (string | number)[] = [];
  if (ownerId !== undefined) {
    where.push('owner_id = ?');
    params.push(ownerId);
  }
  if (q) {
    where.push('title LIKE ?');
    params.push(`%${q}%`);
  }
  const rows = db
    .prepare(`SELECT * FROM sheets WHERE ${where.join(' AND ')} ORDER BY updated_at DESC, id DESC LIMIT 500`)
    .all(...params) as unknown as SheetRow[];
  return rows.map((r) => {
    let parsed: { tabs?: { name: string; cells: number }[]; cells?: number } = {};
    try {
      parsed = JSON.parse(r.summary || '{}');
    } catch {
      parsed = {};
    }
    return {
      ...r,
      cells: parsed.cells ?? 0,
      tabs: parsed.tabs ?? [],
    };
  });
}

/** Only the owner edits; a public sheet is readable by anyone, including anonymous visitors. */
export function accessFor(
  row: SheetRow,
  userId: number | null,
): { canView: boolean; canEdit: boolean } {
  const mine = userId !== null && row.owner_id === userId;
  return { canView: mine || row.visibility === 'public', canEdit: mine };
}

export function listPublicSheets(q?: string): (SheetSummary & { owner: string })[] {
  const where = ["deleted_at IS NULL", "visibility = 'public'"];
  const params: (string | number)[] = [];
  if (q) {
    where.push('title LIKE ?');
    params.push(`%${q}%`);
  }
  const rows = db
    .prepare(
      `SELECT s.*, u.username AS owner_name FROM sheets s LEFT JOIN users u ON u.id = s.owner_id
       WHERE ${where.join(' AND ')} ORDER BY s.updated_at DESC, s.id DESC LIMIT 200`,
    )
    .all(...params) as unknown as (SheetRow & { owner_name: string | null })[];
  return rows.map((r) => {
    let parsed: { tabs?: { name: string; cells: number }[]; cells?: number } = {};
    try {
      parsed = JSON.parse(r.summary || '{}');
    } catch {
      parsed = {};
    }
    return {
      ...r,
      cells: parsed.cells ?? 0,
      tabs: parsed.tabs ?? [],
      owner: r.owner_name ?? '站点',
    };
  });
}

export function sheetStats(): { sheets: number; revisions: number; bytes: number } {  const s = db.prepare('SELECT COUNT(*) AS c FROM sheets WHERE deleted_at IS NULL').get() as { c: number };
  const r = db
    .prepare(
      `SELECT COUNT(*) AS c, COALESCE(SUM(bytes), 0) AS b FROM sheet_revisions
       WHERE sheet_id IN (SELECT id FROM sheets WHERE deleted_at IS NULL)`,
    )
    .get() as { c: number; b: number };
  return { sheets: s.c, revisions: r.c, bytes: r.b };
}

export function touchSheet(id: string): void {
  db.prepare("UPDATE sheets SET updated_at = datetime('now') WHERE id = ?").run(id);
}
