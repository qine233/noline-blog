import { colName, key, parseKey, parseRangeText, refText, type Rect } from '../../src/sheets/a1.js';
import { activeTab, getTab, type Cell, type Op, type SheetDoc, type SheetTab } from '../../src/sheets/doc.js';
import { formatValue } from '../../src/sheets/format.js';
import { isError as isErrorValue } from '../../src/sheets/formula/types.js';
import { functionNames } from '../../src/sheets/formula/functions.js';
import { parseDelimited, tableToDelimited } from '../../src/sheets/csv.js';

export interface GridHost {
  doc(): SheetDoc;
  commit(ops: Op[]): void;
  onCursor(rect: Rect | null): void;
  confirm(message: string): boolean;
  username(): string;
  editable(): boolean;
  /** Called when a read-only sheet gets an editing gesture. */
  onLocked?(): void;
  peers(): { clientId: string; name: string; color: string; selection: { tab: string; a1: string; to?: string } | null }[];
}

const COL_W = 104;
const ROW_H = 28;
const HEAD_W = 52;
const HEAD_H = 28;
const HANDLE = 7;

interface Metrics {
  xs: number[];
  ys: number[];
}

/** Canvas colours come from the same custom properties the DOM uses. */
interface Palette {
  surface: string;
  line: string;
  ink: string;
  muted: string;
  head: string;
  headLine: string;
  headActive: string;
  headActiveInk: string;
  accent: string;
  accentSoft: string;
  accentRing: string;
  danger: string;
  font: string;
  bold: string;
}

function palette(): Palette {
  const cs = getComputedStyle(document.documentElement);
  const v = (name: string, fallback: string) => cs.getPropertyValue(name).trim() || fallback;
  const stack = '-apple-system, "SF Pro Text", system-ui, "PingFang SC", sans-serif';
  return {
    surface: v('--grid-surface', '#ffffff'),
    line: v('--grid-line', 'rgba(54, 54, 54, 0.13)'),
    ink: v('--grid-ink', '#363636'),
    muted: v('--grid-muted', 'rgba(54, 54, 54, 0.78)'),
    head: v('--grid-head', '#f7f7f9'),
    headLine: v('--grid-head-line', 'rgba(54, 54, 54, 0.13)'),
    headActive: v('--grid-head-active', 'rgba(66, 90, 239, 0.14)'),
    headActiveInk: v('--grid-head-active-ink', '#425aef'),
    accent: v('--accent', '#425aef'),
    accentSoft: v('--accent-soft', 'rgba(66, 90, 239, 0.10)'),
    accentRing: v('--accent-ring', 'rgba(66, 90, 239, 0.35)'),
    danger: v('--danger', '#c8322c'),
    font: `14px ${stack}`,
    bold: `600 14px ${stack}`,
  };
}

/** A stored light background keeps dark ink in dark mode, and vice versa. */
type SetOp = Extract<Op, { k: 'set' }>;

function inkFor(bg: string): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(bg.trim()) ?? /^#?([0-9a-f]{3})$/i.exec(bg.trim());
  if (!m) return '#1d1d1f';
  let hex = m[1];
  if (hex.length === 3) hex = hex.split('').map((ch) => ch + ch).join('');
  const n = parseInt(hex, 16);
  const lum = (0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255;
  return lum > 0.62 ? '#1d1d1f' : '#f2f2f5';
}

export class Grid {
  private ctx: CanvasRenderingContext2D;
  private dpr = 1;
  private scrollX = 0;
  private scrollY = 0;
  private sel: Rect = { r1: 0, c1: 0, r2: 0, c2: 0 };
  private anchor = { r: 0, c: 0 };
  private dragging: 'cell' | 'fill' | 'col' | 'row' | null = null;
  private dragStart = { r: 0, c: 0 };
  private fillSrc: Rect | null = null;
  private editor: HTMLTextAreaElement | null = null;
  private editorAt: { r: number; c: number } | null = null;
  private dirty = true;
  private metrics: Metrics = { xs: [], ys: [] };
  private undo: { ops: Op[]; inverse: Op[] }[] = [];
  private redo: { ops: Op[]; inverse: Op[] }[] = [];
  private clipboard: { rows: (string | number | boolean | null)[][]; cut: Rect | null; doc: SheetTab } | null = null;
  private raf = 0;
  private hover: { r: number; c: number } | null = null;
  private pal: Palette = palette();

  constructor(private wrap: HTMLElement, private host: GridHost) {
    const canvas = document.createElement('canvas');
    canvas.className = 'sheet-canvas';
    this.wrap.appendChild(canvas);
    this.ctx = canvas.getContext('2d')!;
    this.bind(canvas);
    new ResizeObserver(() => this.resize()).observe(this.wrap);
    this.resize();
    this.rebuildMetrics();
  }

  private get canvas(): HTMLCanvasElement {
    return this.wrap.querySelector('canvas.sheet-canvas') as HTMLCanvasElement;
  }

  /** Selection and scrolling stay available in a read-only sheet; nothing below writes. */
  private emit(ops: Op[]): void {
    if (!ops.length || !this.host.editable()) return;
    this.host.commit(ops);
  }

  /** Re-read the design tokens, for example after the appearance changed. */
  refreshPalette(): void {
    this.pal = palette();
    this.invalidate();
  }

  private tab(): SheetTab {
    return activeTab(this.host.doc());
  }

  // --- geometry -----------------------------------------------------------

  private width(c: number): number {
    return this.tab().widths[String(c)] ?? COL_W;
  }

  private height(r: number): number {
    return this.tab().heights[String(r)] ?? ROW_H;
  }

  private rebuildMetrics(): void {
    const tab = this.tab();
    const xs: number[] = [HEAD_W];
    for (let c = 0; c < tab.cols; c++) xs.push(xs[c] + this.width(c));
    const ys: number[] = [HEAD_H];
    for (let r = 0; r < tab.rows; r++) ys.push(ys[r] + this.height(r));
    this.metrics = { xs, ys };
  }

  private xOf(c: number): number {
    return this.metrics.xs[c] ?? HEAD_W;
  }

  private yOf(r: number): number {
    return this.metrics.ys[r] ?? HEAD_H;
  }

  private firstVisibleY(): number {
    const ys = this.metrics.ys;
    const target = this.scrollY + HEAD_H;
    let lo = 0;
    let hi = ys.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (ys[mid] < target) lo = mid + 1;
      else hi = mid;
    }
    return Math.max(this.tab().frozen.r, lo - 1);
  }

  private firstVisibleX(): number {
    const xs = this.metrics.xs;
    const target = this.scrollX + HEAD_W;
    let lo = 0;
    let hi = xs.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (xs[mid] < target) lo = mid + 1;
      else hi = mid;
    }
    return Math.max(this.tab().frozen.c, lo - 1);
  }

  private hit(x: number, y: number): { r: number; c: number; zone: 'cell' | 'colhead' | 'rowhead' | 'corner' | 'none' } {
    const tab = this.tab();
    if (x < HEAD_W) return y < HEAD_H ? { r: -1, c: -1, zone: 'corner' } : { r: this.rowAt(y), c: -1, zone: 'rowhead' };
    if (y < HEAD_H) return { r: -1, c: this.colAt(x), zone: 'colhead' };
    const r = this.rowAt(y);
    const c = this.colAt(x);
    if (r >= tab.rows || c >= tab.cols) return { r, c, zone: 'none' };
    return { r, c, zone: 'cell' };
  }

  private rowAt(y: number): number {
    const ys = this.metrics.ys;
    const target = y + this.scrollY;
    let lo = 0;
    let hi = ys.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (ys[mid] <= target) lo = mid;
      else hi = mid - 1;
    }
    return Math.max(0, lo);
  }

  private colAt(x: number): number {
    const xs = this.metrics.xs;
    const target = x + this.scrollX;
    let lo = 0;
    let hi = xs.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (xs[mid] <= target) lo = mid;
      else hi = mid - 1;
    }
    return Math.max(0, lo);
  }

  private resize(): void {
    const rect = this.wrap.getBoundingClientRect();
    this.dpr = Math.min(3, window.devicePixelRatio || 1);
    const canvas = this.canvas;
    canvas.width = Math.max(1, Math.round(rect.width * this.dpr));
    canvas.height = Math.max(1, Math.round(rect.height * this.dpr));
    canvas.style.width = `${rect.width}px`;
    canvas.style.height = `${rect.height}px`;
    this.invalidate();
  }

  invalidate(): void {
    this.dirty = true;
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      this.paint();
    });
  }

  refresh(): void {
    this.rebuildMetrics();
    this.invalidate();
  }

  // --- painting -----------------------------------------------------------

  private paint(): void {
    const ctx = this.ctx;
    const canvas = this.canvas;
    const tab = this.tab();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    const w = canvas.width / this.dpr;
    const h = canvas.height / this.dpr;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = this.pal.surface;
    ctx.fillRect(0, 0, w, h);

    const frozenRows = Math.min(tab.frozen.r, tab.rows - 1);
    const frozenCols = Math.min(tab.frozen.c, tab.cols - 1);
    const frozenH = frozenRows > 0 ? this.yOf(frozenRows + 1) - HEAD_H : 0;
    const frozenW = frozenCols > 0 ? this.xOf(frozenCols + 1) - HEAD_W : 0;
    const bodyX = HEAD_W + (frozenRows >= 0 ? 0 : 0);
    const bodyY = HEAD_H + frozenH;
    const maxRow = frozenRows >= 0 ? frozenRows : tab.rows - 1;

    const r0 = this.firstVisibleY();
    const c0 = this.firstVisibleX();
    ctx.save();
    ctx.beginPath();
    ctx.rect(bodyX, bodyY, w - bodyX, h - bodyY);
    ctx.clip();
    this.paintCells(ctx, tab, r0, this.lastVisible('y', bodyY + frozenH, h), c0, this.lastVisible('x', bodyX + frozenW, w), false, frozenRows, frozenCols);
    ctx.restore();

    if (frozenRows > 0 || frozenCols > 0) this.paintFrozen(ctx, tab, frozenRows, frozenCols, w, h);
    this.paintHeads(ctx, tab, w, h, frozenRows, frozenCols);
    this.paintSelection(ctx, tab, w, h);
    this.paintPeers(ctx, tab, w, h);
    this.positionEditor();
    void maxRow;
  }

  private lastVisible(axis: 'x' | 'y', from: number, size: number): number {
    const tab = this.tab();
    if (axis === 'y') {
      let r = this.firstVisibleY();
      while (r < tab.rows && this.yOf(r) - this.scrollY < size + HEAD_H) r++;
      return Math.min(tab.rows - 1, r);
    }
    let c = this.firstVisibleX();
    while (c < tab.cols && this.xOf(c) - this.scrollX < size + HEAD_W) c++;
    return Math.min(tab.cols - 1, c);
  }

  private paintFrozen(ctx: CanvasRenderingContext2D, tab: SheetTab, fr: number, fc: number, w: number, h: number): void {
    if (fr > 0) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(HEAD_W, HEAD_H, w - HEAD_W, this.yOf(fr + 1) - HEAD_H);
      ctx.clip();
      this.paintCells(ctx, tab, 0, fr, this.firstVisibleX(), this.lastVisible('x', HEAD_W, w), true, fr, fc);
      ctx.restore();
    }
    if (fc > 0) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(HEAD_W, HEAD_H + (fr > 0 ? this.yOf(fr + 1) - HEAD_H : 0), this.xOf(fc + 1) - HEAD_W, h);
      ctx.clip();
      this.paintCells(ctx, tab, this.firstVisibleY(), this.lastVisible('y', HEAD_H, h), 0, fc, true, fr, fc);
      ctx.restore();
    }
  }

  private paintCells(
    ctx: CanvasRenderingContext2D,
    tab: SheetTab,
    r0: number,
    r1: number,
    c0: number,
    c1: number,
    frozen: boolean,
    fr: number,
    fc: number,
  ): void {
    const w = this.canvas.width / this.dpr;
    const h = this.canvas.height / this.dpr;
    const merges = tab.merges.map((m) => parseRangeText(m)).filter(Boolean) as Rect[];
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const merge = merges.find((m) => r >= m.r1 && r <= m.r2 && c >= m.c1 && c <= m.c2);
        if (merge && (merge.r1 !== r || merge.c1 !== c)) continue;
        const box = this.cellPos(r, c, tab, merge);
        if (box.y + box.h < HEAD_H || box.x + box.w < HEAD_W || box.y > h || box.x > w) continue;
        this.paintCell(ctx, tab, r, c, box, merge, fr, fc, frozen);
      }
    }
  }

  /** Screen position of a cell, honouring frozen panes, scroll and merges. */
  private cellPos(r: number, c: number, tab: SheetTab, merge?: Rect | null): { x: number; y: number; w: number; h: number } {
    const fr = tab.frozen.r;
    const fc = tab.frozen.c;
    const spanC = merge ? merge.c2 - merge.c1 + 1 : 1;
    const spanR = merge ? merge.r2 - merge.r1 + 1 : 1;
    let w = 0;
    let h = 0;
    for (let i = 0; i < spanC; i++) w += this.width(c + i);
    for (let i = 0; i < spanR; i++) h += this.height(r + i);
    const rawX = c > fc ? this.xOf(c) - this.scrollX : this.xOf(c);
    const rawY = r > fr ? this.yOf(r) - this.scrollY : this.yOf(r);
    return { x: Math.max(HEAD_W, rawX), y: Math.max(HEAD_H, rawY), w, h };
  }

  private paintCell(
    ctx: CanvasRenderingContext2D,
    tab: SheetTab,
    r: number,
    c: number,
    box: { x: number; y: number; w: number; h: number },
    merge: Rect | undefined,
    fr: number,
    fc: number,
    frozen: boolean,
  ): void {
    const { x: left, y: top, w: cw, h: ch } = box;
    const cell = tab.cells[key(r, c)];
    ctx.fillStyle = cell?.s?.bg ?? this.pal.surface;
    ctx.fillRect(left, top, cw, ch);
    ctx.strokeStyle = this.pal.line;
    ctx.lineWidth = 1;
    ctx.strokeRect(left + 0.5, top + 0.5, cw - 1, ch - 1);
    if (!cell) return;

    const label = formatValue(cell.v ?? '', cell.s?.fmt);
    if (!label) return;

    const pad = 5;
    ctx.font = cell.s?.b ? this.pal.bold : this.pal.font;
    ctx.fillStyle = isErrorValue(cell.v)
      ? this.pal.danger
      : cell.s?.fg ?? (cell.s?.bg ? inkFor(cell.s.bg) : this.pal.ink);
    ctx.textBaseline = 'middle';
    const align = cell.s?.ha ?? (typeof cell.v === 'number' ? 'r' : typeof cell.v === 'string' ? 'l' : 'c');
    ctx.textAlign = align === 'c' ? 'center' : align === 'r' ? 'right' : 'left';
    const tx = align === 'r' ? left + cw - pad : align === 'c' ? left + cw / 2 : left + pad;
    const ty = cell.s?.va === 't' ? top + 12 : cell.s?.va === 'b' ? top + ch - 12 : top + ch / 2;

    ctx.save();
    ctx.beginPath();
    ctx.rect(left + 1, top + 1, cw - 2, ch - 2);
    ctx.clip();
    if (cell.s?.wrap && !merge) {
      const lines = String(label).split('\n');
      lines.slice(0, Math.max(1, Math.floor((ch - 6) / 16))).forEach((line, i) => {
        ctx.fillText(line, tx, top + 12 + i * 16);
      });
    } else {
      const single = String(label).replace(/\n/g, ' ');
      if (ctx.measureText(single).width > cw - pad * 2) {
        let cut = single;
        while (cut.length > 1 && ctx.measureText(`${cut}…`).width > cw - pad * 2) cut = cut.slice(0, -1);
        ctx.fillText(`${cut}…`, tx, ty);
      } else {
        ctx.fillText(single, tx, ty);
      }
    }
    ctx.restore();
    void fr;
    void fc;
    void frozen;
  }


  private paintHeads(ctx: CanvasRenderingContext2D, tab: SheetTab, w: number, h: number, fr: number, fc: number): void {
    ctx.fillStyle = this.pal.head;
    ctx.fillRect(0, 0, HEAD_W, h);
    ctx.fillRect(0, 0, w, HEAD_H);
    ctx.strokeStyle = this.pal.headLine;
    ctx.beginPath();
    ctx.moveTo(HEAD_W + 0.5, 0);
    ctx.lineTo(HEAD_W + 0.5, h);
    ctx.moveTo(0, HEAD_H + 0.5);
    ctx.lineTo(w, HEAD_H + 0.5);
    ctx.stroke();

    ctx.font = '11px system-ui, -apple-system, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    const c0 = this.firstVisibleX();
    const c1 = this.lastVisible('x', HEAD_W, w);
    for (let c = c0; c <= c1; c++) {
      if (c <= fc && fr < 0) continue;
      const x = this.xOf(c) - (c > fc ? this.scrollX : 0);
      const cw = this.width(c);
      if (x + cw < HEAD_W) continue;
      const inside = this.sel.c1 <= c && c <= this.sel.c2;
      ctx.fillStyle = inside ? this.pal.headActive : this.pal.head;
      ctx.fillRect(Math.max(HEAD_W, x), 0, cw, HEAD_H);
      ctx.fillStyle = inside ? this.pal.headActiveInk : this.pal.muted;
      ctx.fillText(colName(c), x + cw / 2, HEAD_H / 2);
      ctx.strokeStyle = this.pal.headLine;
      ctx.strokeRect(x + 0.5, 0.5, cw - 1, HEAD_H - 1);
    }
    const r0 = this.firstVisibleY();
    const r1 = this.lastVisible('y', HEAD_H, h);
    for (let r = r0; r <= r1; r++) {
      const y = this.yOf(r) - (r > fr ? this.scrollY : 0);
      const rh = this.height(r);
      if (y + rh < HEAD_H) continue;
      const inside = this.sel.r1 <= r && r <= this.sel.r2;
      ctx.fillStyle = inside ? this.pal.headActive : this.pal.head;
      ctx.fillRect(0, Math.max(HEAD_H, y), HEAD_W, rh);
      ctx.fillStyle = inside ? this.pal.headActiveInk : this.pal.muted;
      ctx.fillText(String(r + 1), HEAD_W / 2, y + rh / 2);
      ctx.strokeStyle = this.pal.headLine;
      ctx.strokeRect(0.5, y + 0.5, HEAD_W - 1, rh - 1);
    }
    ctx.fillStyle = this.pal.head;
    ctx.fillRect(0, 0, HEAD_W, HEAD_H);
    ctx.strokeStyle = this.pal.headLine;
    ctx.strokeRect(0.5, 0.5, HEAD_W - 1, HEAD_H - 1);
  }

  private paintSelection(ctx: CanvasRenderingContext2D, tab: SheetTab, w: number, h: number): void {
    const sel = norm(this.sel);
    ctx.save();
    ctx.fillStyle = this.pal.accentSoft;
    ctx.strokeStyle = this.pal.accentRing;
    ctx.lineWidth = 1;
    for (let r = sel.r1; r <= sel.r2; r++) {
      for (let c = sel.c1; c <= sel.c2; c++) {
        const box = this.cellBox(r, c, tab);
        if (box.y > h || box.x > w) continue;
        ctx.fillRect(box.x, box.y, box.w, box.h);
      }
    }
    const first = this.cellBox(sel.r1, sel.c1, tab);
    const last = this.cellBox(sel.r2, sel.c2, tab);
    ctx.strokeRect(first.x + 0.5, first.y + 0.5, last.x + last.w - first.x - 1, last.y + last.h - first.y - 1);
    const active = this.cellBox(this.anchor.r, this.anchor.c, tab);
    ctx.strokeStyle = this.pal.accent;
    ctx.lineWidth = 1.6;
    ctx.strokeRect(active.x + 0.5, active.y + 0.5, active.w - 1, active.h - 1);
    ctx.fillStyle = this.pal.accent;
    ctx.fillRect(last.x + last.w - HANDLE / 2 - 1, last.y + last.h - HANDLE / 2 - 1, HANDLE, HANDLE);
    ctx.restore();
  }

  private paintPeers(ctx: CanvasRenderingContext2D, tab: SheetTab, _w: number, _h: number): void {
    for (const peer of this.host.peers()) {
      const sel = peer.selection;
      if (!sel) continue;
      const owner = getTab(this.host.doc(), sel.tab);
      if (!owner || owner.id !== tab.id) continue;
      const from = parseKey(sel.a1);
      const to = sel.to ? parseKey(sel.to) : from;
      if (!from || !to) continue;
      const a = this.cellBox(Math.min(from.r, to.r), Math.min(from.c, to.c), tab);
      const b = this.cellBox(Math.max(from.r, to.r), Math.max(from.c, to.c), tab);
      ctx.save();
      ctx.strokeStyle = peer.color;
      ctx.lineWidth = 1.6;
      ctx.strokeRect(a.x + 0.5, a.y + 0.5, b.x + b.w - a.x - 1, b.y + b.h - a.y - 1);
      ctx.fillStyle = peer.color;
      ctx.font = '11px system-ui, sans-serif';
      ctx.textBaseline = 'bottom';
      ctx.textAlign = 'left';
      const label = peer.name || '协作者';
      const tw = ctx.measureText(label).width + 8;
      ctx.fillRect(a.x, Math.max(HEAD_H, a.y - 15), tw, 15);
      ctx.fillStyle = this.pal.surface;
      ctx.fillText(label, a.x + 4, Math.max(HEAD_H, a.y - 1));
      ctx.restore();
    }
  }

  private cellBox(r: number, c: number, tab: SheetTab): { x: number; y: number; w: number; h: number } {
    const merge = (tab.merges.map((m) => parseRangeText(m)).filter(Boolean) as Rect[]).find(
      (m) => r >= m.r1 && r <= m.r2 && c >= m.c1 && c <= m.c2,
    );
    return this.cellPos(r, c, tab, merge);
  }

  // --- input --------------------------------------------------------------

  private bind(canvas: HTMLCanvasElement): void {
    canvas.addEventListener('mousedown', (e) => this.onDown(e));
    canvas.addEventListener('mousemove', (e) => this.onMove(e));
    window.addEventListener('mouseup', () => this.onUp());
    canvas.addEventListener('dblclick', () => this.beginEdit());
    canvas.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    canvas.tabIndex = 0;
    canvas.addEventListener('keydown', (e) => this.onKey(e));
    canvas.addEventListener('copy', (e) => this.onCopy(e, false));
    canvas.addEventListener('cut', (e) => this.onCopy(e, true));
    canvas.addEventListener('paste', (e) => this.onPaste(e));
    canvas.addEventListener('blur', () => {
      // Focus moves into the cell editor right after beginEdit(); only commit
      // when focus truly leaves both the canvas and the editor.
      setTimeout(() => {
        if (this.editor && document.activeElement !== this.editor) this.commitEdit();
      }, 0);
    });
  }

  focus(): void {
    this.canvas.focus();
  }

  private onDown(e: MouseEvent): void {
    const box = this.canvas.getBoundingClientRect();
    const x = e.clientX - box.left;
    const y = e.clientY - box.top;
    if (this.editor) this.commitEdit();
    if (e.shiftKey) {
      const at = this.hit(x, y);
      this.sel = { r1: this.anchor.r, c1: this.anchor.c, r2: at.r, c2: at.c };
      this.dragging = 'cell';
      this.invalidate();
      this.report();
      return;
    }
    const rect0 = norm(this.sel);
    const active = this.cellBox(rect0.r2, rect0.c2, this.tab());
    if (
      x >= active.x + active.w - HANDLE &&
      x <= active.x + active.w + 2 &&
      y >= active.y + active.h - HANDLE &&
      y <= active.y + active.h + 2
    ) {
      this.dragging = 'fill';
      this.fillSrc = rect0;
      this.dragStart = { r: rect0.r2, c: rect0.c2 };
      return;
    }
    const edge = this.overEdge(x, y);
    if (edge?.axis === 'col') {
      this.dragging = 'col';
      this.dragStart = { r: 0, c: edge.index };
      this.sel = { r1: 0, c1: edge.index, r2: 0, c2: edge.index };
      return;
    }
    if (edge?.axis === 'row') {
      this.dragging = 'row';
      this.dragStart = { r: edge.index, c: 0 };
      this.sel = { r1: edge.index, c1: 0, r2: edge.index, c2: 0 };
      return;
    }
    const at = this.hit(x, y);
    if (at.zone === 'colhead') {
      this.sel = { r1: 0, c1: at.c, r2: this.tab().rows - 1, c2: at.c };
      this.anchor = { r: 0, c: at.c };
      this.dragging = 'cell';
      this.invalidate();
      this.report();
      return;
    }
    if (at.zone === 'rowhead') {
      this.sel = { r1: at.r, c1: 0, r2: at.r, c2: this.tab().cols - 1 };
      this.anchor = { r: at.r, c: 0 };
      this.dragging = 'cell';
      this.invalidate();
      this.report();
      return;
    }
    if (at.zone === 'corner') {
      this.selectAll();
      return;
    }
    this.anchor = { r: at.r, c: at.c };
    this.sel = { r1: at.r, c1: at.c, r2: at.r, c2: at.c };
    this.dragging = 'cell';
    this.scrollIntoView(at.r, at.c);
    this.invalidate();
    this.report();
  }

  private onMove(e: MouseEvent): void {
    const box = this.canvas.getBoundingClientRect();
    const x = e.clientX - box.left;
    const y = e.clientY - box.top;
    const at = this.hit(x, y);
    if (!this.dragging) {
      const resizing = this.overEdge(x, y);
      this.canvas.style.cursor = resizing ? (resizing.axis === 'col' ? 'col-resize' : 'row-resize') : at.zone === 'cell' ? 'cell' : 'default';
      return;
    }
    if (this.dragging === 'fill') {
      const src = this.fillSrc ?? { r1: this.anchor.r, c1: this.anchor.c, r2: this.anchor.r, c2: this.anchor.c };
      this.sel = norm({
        r1: Math.min(src.r1, at.r),
        c1: Math.min(src.c1, at.c),
        r2: Math.max(src.r2, at.r),
        c2: Math.max(src.c2, at.c),
      });
      this.invalidate();
      this.report();
      return;
    }
    const tab = this.tab();
    if (this.dragging === 'col') {
      const index = this.dragStart.c;
      const size = Math.max(28, Math.round(x - (this.xOf(index) - this.scrollX)));
      this.emit([{ k: 'dim', tab: tab.id, axis: 'w', at: index, size }]);
      this.rebuildMetrics();
      this.invalidate();
      return;
    }
    if (this.dragging === 'row') {
      const index = this.dragStart.r;
      const size = Math.max(20, Math.round(y - (this.yOf(index) - this.scrollY)));
      this.emit([{ k: 'dim', tab: tab.id, axis: 'h', at: index, size }]);
      this.rebuildMetrics();
      this.invalidate();
      return;
    }
    this.sel = norm({ r1: this.anchor.r, c1: this.anchor.c, r2: at.r, c2: at.c });
    this.scrollIntoView(at.r, at.c);
    this.invalidate();
    this.report();
  }

  private overEdge(x: number, y: number): { axis: 'col' | 'row'; index: number } | null {
    if (y < HEAD_H && x > HEAD_W) {
      const c = this.colAt(x);
      const right = this.xOf(c) + this.width(c) - this.scrollX;
      if (Math.abs(right - x) < 4) return { axis: 'col', index: c };
      const left = this.xOf(c) - this.scrollX;
      if (c > 0 && Math.abs(left - x) < 4) return { axis: 'col', index: c - 1 };
    }
    if (x < HEAD_W && y > HEAD_H) {
      const r = this.rowAt(y);
      const bottom = this.yOf(r) + this.height(r) - this.scrollY;
      if (Math.abs(bottom - y) < 4) return { axis: 'row', index: r };
      const top = this.yOf(r) - this.scrollY;
      if (r > 0 && Math.abs(top - y) < 4) return { axis: 'row', index: r - 1 };
    }
    return null;
  }

  private onUp(): void {
    if (this.dragging === 'fill') this.applyFill();
    this.dragging = null;
  }

  private onWheel(e: WheelEvent): void {
    e.preventDefault();
    const tab = this.tab();
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? this.canvas.height / this.dpr : 1;
    const dx = e.deltaX * unit;
    const dy = e.deltaY * unit;
    if (e.shiftKey && !e.deltaX) {
      this.scrollX = clamp(this.scrollX + dy, 0, Math.max(0, this.xOf(tab.cols) - (this.canvas.width / this.dpr - HEAD_W)));
    } else {
      this.scrollX = clamp(this.scrollX + dx, 0, Math.max(0, this.xOf(tab.cols) - (this.canvas.width / this.dpr - HEAD_W)));
      this.scrollY = clamp(this.scrollY + dy, 0, Math.max(0, this.yOf(tab.rows) - (this.canvas.height / this.dpr - HEAD_H)));
    }
    this.invalidate();
    this.report();
  }

  private report(): void {
    this.host.onCursor(norm(this.sel));
    window.dispatchEvent(
      new CustomEvent('sheet:cursor', {
        detail: {
          a1: refText(this.anchor.r, this.anchor.c),
          range: rangeLabel(norm(this.sel)),
          cell: this.tab().cells[key(this.anchor.r, this.anchor.c)],
          stats: this.selectionStats(),
        },
      }),
    );
  }

  selectionStats(): { count: number; sum: number; avg: number; numbers: number; text: number; empty: number } {
    const tab = this.tab();
    const sel = norm(this.sel);
    let count = 0;
    let numbers = 0;
    let text = 0;
    let empty = 0;
    let sum = 0;
    for (let r = sel.r1; r <= Math.min(sel.r2, tab.rows - 1); r++) {
      for (let c = sel.c1; c <= Math.min(sel.c2, tab.cols - 1); c++) {
        count++;
        const cell = tab.cells[key(r, c)];
        const v = cell?.v ?? null;
        if (v === null || v === '') empty++;
        else if (typeof v === 'number') {
          numbers++;
          sum += v;
        } else if (typeof v === 'string') text++;
      }
    }
    return { count, numbers, text, empty, sum, avg: numbers ? sum / numbers : 0 };
  }

  private applyFill(): void {
    const tab = this.tab();
    const src = this.fillSrc;
    this.fillSrc = null;
    if (!src) return;
    const target = norm(this.sel);
    if (target.r1 === src.r1 && target.r2 === src.r2 && target.c1 === src.c1 && target.c2 === src.c2) return;
    const inverse = this.snapshotRect(target, 'content');
    const ops: Op[] = [];
    const copy = (br: number, bc: number, r: number, c: number): void => {
      const base = tab.cells[key(br, bc)];
      ops.push({
        k: 'set',
        tab: tab.id,
        a1: key(r, c),
        f: base?.f ? translateFormula(base.f, r - br, c - bc) : null,
        v: base?.f ? null : (base?.v ?? null),
        s: base?.s ?? null,
      } as Op);
    };
    const spanR = src.r2 - src.r1 + 1;
    const spanC = src.c2 - src.c1 + 1;
    if (target.r2 > src.r2) {
      for (let r = src.r2 + 1; r <= target.r2; r++) {
        const br = src.r1 + ((r - src.r2 - 1) % spanR);
        for (let c = src.c1; c <= src.c2; c++) copy(br, c, r, c);
      }
    } else if (target.r1 < src.r1) {
      for (let r = src.r1 - 1; r >= target.r1; r--) {
        const br = src.r2 - ((src.r1 - 1 - r) % spanR);
        for (let c = src.c1; c <= src.c2; c++) copy(br, c, r, c);
      }
    } else if (target.c2 > src.c2) {
      for (let c = src.c2 + 1; c <= target.c2; c++) {
        const bc = src.c1 + ((c - src.c2 - 1) % spanC);
        for (let r = src.r1; r <= src.r2; r++) copy(r, bc, r, c);
      }
    } else if (target.c1 < src.c1) {
      for (let c = src.c1 - 1; c >= target.c1; c--) {
        const bc = src.c2 - ((src.c1 - 1 - c) % spanC);
        for (let r = src.r1; r <= src.r2; r++) copy(r, bc, r, c);
      }
    }
    this.batch(ops.slice(0, 5000), inverse);
    this.sel = target;
    this.invalidate();
  }

  // --- editing ------------------------------------------------------------

  beginEdit(prefill?: string): void {
    if (!this.host.editable()) {
      this.host.onLocked?.();
      return;
    }
    const tab = this.tab();
    const { r, c } = this.anchor;
    if (r >= tab.rows || c >= tab.cols) return;
    if (this.editor) this.commitEdit();
    const box = this.cellBox(r, c, tab);
    const ta = document.createElement('textarea');
    ta.className = 'sheet-editor';
    const cell = tab.cells[key(r, c)];
    ta.value = prefill ?? cell?.f ?? (cell?.v === undefined || cell?.v === null ? '' : String(cell.v));
    ta.style.left = `${box.x}px`;
    ta.style.top = `${box.y}px`;
    ta.style.width = `${Math.max(140, box.w)}px`;
    ta.style.minHeight = `${box.h}px`;
    ta.spellcheck = false;
    this.wrap.appendChild(ta);
    this.editor = ta;
    this.editorAt = { r, c };
    ta.focus();
    const end = ta.value.length;
    if (prefill === undefined) ta.setSelectionRange(end, end);
    else ta.setSelectionRange(end, end);
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && e.altKey) {
        e.preventDefault();
        const pos = ta.selectionStart ?? ta.value.length;
        ta.value = `${ta.value.slice(0, pos)}\n${ta.value.slice(ta.selectionEnd ?? pos)}`;
        ta.selectionStart = ta.selectionEnd = pos + 1;
        this.updateAutosuggest(ta);
      } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        this.commitEdit();
      } else if (e.key === 'Enter' && e.shiftKey) {
        e.preventDefault();
        this.commitEdit('up');
      } else if (e.key === 'Enter') {
        e.preventDefault();
        this.commitEdit('down');
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.cancelEdit();
      } else if (e.key === 'Tab') {
        e.preventDefault();
        this.commitEdit(e.shiftKey ? 'left' : 'right');
      }
    });
    ta.addEventListener('input', () => this.updateAutosuggest(ta));
    ta.addEventListener('blur', () => {
      if (this.editor === ta) this.commitEdit();
    });
    this.updateAutosuggest(ta);
  }

  private suggest: HTMLDivElement | null = null;

  private updateAutosuggest(ta: HTMLTextAreaElement): void {
    const value = ta.value;
    const upto = value.slice(0, ta.selectionStart ?? value.length);
    if (!upto.trimStart().startsWith('=')) {
      this.suggest?.remove();
      this.suggest = null;
      return;
    }
    const m = /[A-Za-z][A-Za-z0-9.]*$/.exec(upto);
    const frag = m?.[0]?.toUpperCase();
    if (!frag || frag.length < 2) {
      this.suggest?.remove();
      this.suggest = null;
      return;
    }
    const hits = functionNames()
      .filter((n) => n.startsWith(frag) && n !== frag)
      .slice(0, 8);
    if (!hits.length) {
      this.suggest?.remove();
      this.suggest = null;
      return;
    }
    if (!this.suggest) {
      this.suggest = document.createElement('div');
      this.suggest.className = 'sheet-suggest';
      this.wrap.appendChild(this.suggest);
    }
    const box = ta.getBoundingClientRect();
    const host = this.wrap.getBoundingClientRect();
    this.suggest.style.left = `${box.left - host.left}px`;
    this.suggest.style.top = `${box.bottom - host.top + 2}px`;
    this.suggest.innerHTML = hits.map((h) => `<button data-fn="${h}" type="button">${h}(…)</button>`).join('');
    this.suggest.querySelectorAll('button').forEach((btn) => {
      btn.addEventListener('mousedown', (e) => {
        e.preventDefault();
        const name = (btn as HTMLButtonElement).dataset.fn!;
        const start = (ta.selectionStart ?? value.length) - (m![0].startsWith('=') ? m![0].length - 1 : m![0].length);
        ta.value = value.slice(0, start) + name + '(' + value.slice(ta.selectionStart ?? value.length);
        ta.selectionStart = ta.selectionEnd = start + name.length + 1;
        this.suggest?.remove();
        this.suggest = null;
        ta.focus();
      });
    });
  }

  private cancelEdit(): void {
    this.editor?.remove();
    this.editor = null;
    this.editorAt = null;
    this.suggest?.remove();
    this.suggest = null;
    this.focus();
  }

  private commitEdit(dir: 'down' | 'up' | 'left' | 'right' | 'none' = 'none'): void {
    const ta = this.editor;
    const at = this.editorAt;
    if (!ta || !at) return;
    const raw = ta.value;
    this.editor = null;
    this.editorAt = null;
    this.suggest?.remove();
    this.suggest = null;
    ta.remove();

    const tab = this.tab();
    const prev = tab.cells[key(at.r, at.c)];
    const op = this.parseValue(raw, at.r, at.c);
    const unchanged =
      (op.f ?? null) === (prev?.f ?? null) && String(op.v ?? '') === String(prev?.v ?? '');
    if (!unchanged) {
      const before: Op = {
        k: 'set',
        tab: tab.id,
        a1: key(at.r, at.c),
        f: prev?.f ?? null,
        v: prev?.v ?? null,
      } as Op;
      this.record(op, before);
    }

    if (dir === 'down') this.move(1, 0);
    else if (dir === 'up') this.move(-1, 0);
    else if (dir === 'left') this.move(0, -1);
    else if (dir === 'right') this.move(0, 1);
    this.focus();
  }

  private parseValue(raw: string, r: number, c: number): SetOp {
    const tab = this.tab();
    const trimmed = raw.trim();
    if (trimmed === '') return { k: 'set', tab: tab.id, a1: key(r, c), v: null, f: null } as SetOp;
    if (trimmed.startsWith('=')) return { k: 'set', tab: tab.id, a1: key(r, c), f: trimmed, v: null } as SetOp;
    if (/^-?\d+(\.\d+)?$/.test(trimmed)) return { k: 'set', tab: tab.id, a1: key(r, c), v: Number(trimmed), f: null } as SetOp;
    if (/^-?\d+(\.\d+)?%$/.test(trimmed)) return { k: 'set', tab: tab.id, a1: key(r, c), v: Number(trimmed.slice(0, -1)) / 100, f: null } as SetOp;
    return { k: 'set', tab: tab.id, a1: key(r, c), v: trimmed, f: null } as SetOp;
  }

  private positionEditor(): void {
    if (!this.editor || !this.editorAt) return;
    const box = this.cellBox(this.editorAt.r, this.editorAt.c, this.tab());
    this.editor.style.left = `${box.x}px`;
    this.editor.style.top = `${box.y}px`;
  }

  // --- keyboard -----------------------------------------------------------

  private onKey(e: KeyboardEvent): void {
    const mod = e.metaKey || e.ctrlKey;
    const tab = this.tab();
    if (mod && e.key.toLowerCase() === 'z' && !e.shiftKey) {
      e.preventDefault();
      this.undoStep();
      return;
    }
    if (mod && (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey))) {
      e.preventDefault();
      this.redoStep();
      return;
    }
    if (mod && e.key.toLowerCase() === 's') {
      e.preventDefault();
      window.dispatchEvent(new CustomEvent('sheet:save-now'));
      return;
    }
    if (mod && e.key.toLowerCase() === 'b') {
      e.preventDefault();
      this.toggleStyle('b');
      return;
    }
    if (mod && e.key.toLowerCase() === 'i') {
      e.preventDefault();
      this.toggleStyle('i');
      return;
    }
    if (mod && e.key.toLowerCase() === 'u') {
      e.preventDefault();
      this.toggleStyle('u');
      return;
    }
    if (mod && e.key.toLowerCase() === 'd') {
      e.preventDefault();
      this.fillDirection('down');
      return;
    }
    if (mod && e.key.toLowerCase() === 'r') {
      e.preventDefault();
      this.fillDirection('right');
      return;
    }
    if (mod && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      this.selectAll();
      return;
    }
    if (e.key === 'F2') {
      e.preventDefault();
      this.beginEdit();
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      if (e.shiftKey) this.move(-1, 0);
      else this.beginEdit();
      return;
    }
    if (e.key === 'Tab') {
      e.preventDefault();
      this.move(0, e.shiftKey ? -1 : 1);
      return;
    }
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      this.clearSelection();
      return;
    }
    if (e.key === 'Escape') {
      this.sel = { r1: this.anchor.r, c1: this.anchor.c, r2: this.anchor.r, c2: this.anchor.c };
      this.invalidate();
      this.report();
      return;
    }
    const moveKeys: Record<string, [number, number]> = {
      ArrowUp: [-1, 0],
      ArrowDown: [1, 0],
      ArrowLeft: [0, -1],
      ArrowRight: [0, 1],
    };
    if (mod && e.key === 'Home') {
      e.preventDefault();
      if (e.shiftKey) this.sel = norm({ r1: this.anchor.r, c1: this.anchor.c, r2: 0, c2: 0 });
      else {
        this.anchor = { r: 0, c: 0 };
        this.sel = { r1: 0, c1: 0, r2: 0, c2: 0 };
      }
      this.scrollIntoView(0, 0);
      this.invalidate();
      this.report();
      return;
    }
    if (e.key === 'Home') {
      e.preventDefault();
      this.anchor = { r: this.anchor.r, c: 0 };
      this.sel = { r1: this.anchor.r, c1: 0, r2: this.anchor.r, c2: 0 };
      this.scrollIntoView(this.anchor.r, 0);
      this.invalidate();
      this.report();
      return;
    }
    const step = moveKeys[e.key];
    if (step && mod) {
      e.preventDefault();
      const [dr, dc] = step;
      const t = this.jumpTarget(dr, dc);
      if (e.shiftKey) this.sel = norm({ r1: this.anchor.r, c1: this.anchor.c, r2: t.r, c2: t.c });
      else {
        this.anchor = t;
        this.sel = { r1: t.r, c1: t.c, r2: t.r, c2: t.c };
      }
      this.scrollIntoView(t.r, t.c);
      this.invalidate();
      this.report();
      return;
    }
    if (step) {
      e.preventDefault();
      const [dr, dc] = step;
      if (e.shiftKey) {
        const cur = norm(this.sel);
        let { r1, c1, r2, c2 } = cur;
        if (dr) {
          const edge = r1 === this.anchor.r && r2 !== this.anchor.r ? 'r2' : r2 === this.anchor.r && r1 !== this.anchor.r ? 'r1' : dr > 0 ? 'r2' : 'r1';
          if (edge === 'r2') r2 = clamp(r2 + dr, 0, tab.rows - 1);
          else r1 = clamp(r1 + dr, 0, tab.rows - 1);
        }
        if (dc) {
          const edge = c1 === this.anchor.c && c2 !== this.anchor.c ? 'c2' : c2 === this.anchor.c && c1 !== this.anchor.c ? 'c1' : dc > 0 ? 'c2' : 'c1';
          if (edge === 'c2') c2 = clamp(c2 + dc, 0, tab.cols - 1);
          else c1 = clamp(c1 + dc, 0, tab.cols - 1);
        }
        this.sel = { r1, c1, r2, c2 };
        this.scrollIntoView(dr ? (dr > 0 ? r2 : r1) : this.anchor.r, dc ? (dc > 0 ? c2 : c1) : this.anchor.c);
      } else {
        this.move(dr, dc);
        return;
      }
      this.invalidate();
      this.report();
      return;
    }
    if (e.key === 'PageDown' || e.key === 'PageUp') {
      e.preventDefault();
      this.move((e.key === 'PageDown' ? 1 : -1) * 20, 0);
      return;
    }
    if (e.key.length === 1 && !mod && !e.altKey) {
      e.preventDefault();
      this.beginEdit(e.key);
    }
  }

  private move(dr: number, dc: number): void {
    const tab = this.tab();
    const sel = norm(this.sel);
    const r = clamp(this.anchor.r + dr, 0, tab.rows - 1);
    const c = clamp(this.anchor.c + dc, 0, tab.cols - 1);
    this.anchor = { r, c };
    this.sel = { r1: r, c1: c, r2: r, c2: c };
    void sel;
    this.scrollIntoView(r, c);
    this.invalidate();
    this.report();
  }

  private jumpTarget(dr: number, dc: number): { r: number; c: number } {
    const tab = this.tab();
    const maxR = tab.rows - 1;
    const maxC = tab.cols - 1;
    const has = (r: number, c: number): boolean => {
      if (r < 0 || c < 0 || r > maxR || c > maxC) return false;
      const cell = tab.cells[key(r, c)];
      const v = cell?.v;
      return !!cell && v !== null && v !== undefined && v !== '';
    };
    let r = this.anchor.r;
    let c = this.anchor.c;
    if (has(r, c)) {
      while (has(r + dr, c + dc)) {
        r += dr;
        c += dc;
      }
    } else {
      while (r + dr >= 0 && r + dr <= maxR && c + dc >= 0 && c + dc <= maxC && !has(r + dr, c + dc)) {
        r += dr;
        c += dc;
      }
      if (has(r + dr, c + dc)) {
        r += dr;
        c += dc;
      }
    }
    return { r: clamp(r, 0, maxR), c: clamp(c, 0, maxC) };
  }

  private scrollIntoView(r: number, c: number): void {
    const tab = this.tab();
    const fr = tab.frozen.r;
    const fc = tab.frozen.c;
    const viewW = this.canvas.width / this.dpr;
    const viewH = this.canvas.height / this.dpr;
    if (c > fc) {
      const x = this.xOf(c) - this.scrollX;
      if (x + this.width(c) > viewW) this.scrollX = this.xOf(c) + this.width(c) - viewW;
      if (x < this.xOf(fc + 1)) this.scrollX = Math.max(0, this.xOf(c) - this.xOf(fc + 1));
    }
    if (r > fr) {
      const y = this.yOf(r) - this.scrollY;
      if (y + this.height(r) > viewH) this.scrollY = this.yOf(r) + this.height(r) - viewH;
      if (y < this.yOf(fr + 1)) this.scrollY = Math.max(0, this.yOf(r) - this.yOf(fr + 1));
    }
    this.scrollX = clamp(this.scrollX, 0, Math.max(0, this.xOf(tab.cols) - (viewW - HEAD_W)));
    this.scrollY = clamp(this.scrollY, 0, Math.max(0, this.yOf(tab.rows) - (viewH - HEAD_H)));
  }

  private selectAll(): void {
    const tab = this.tab();
    this.sel = { r1: 0, c1: 0, r2: tab.rows - 1, c2: tab.cols - 1 };
    this.invalidate();
    this.report();
  }

  // --- cell operations ----------------------------------------------------

  private record(op: Op, inverse: Op): void {
    this.undo.push({ ops: [op], inverse: [inverse] });
    if (this.undo.length > 500) this.undo.shift();
    this.redo = [];
    this.emit([op]);
  }

  private batch(ops: Op[], inverses: Op[]): void {
    if (!ops.length) return;
    this.undo.push({ ops, inverse: inverses });
    if (this.undo.length > 200) this.undo.shift();
    this.redo = [];
    this.emit(ops);
  }

  private snapshotRect(rect: Rect, what: 'content' | 'format' | 'all' = 'all'): Op[] {
    const tab = this.tab();
    const ops: Op[] = [];
    for (let r = rect.r1; r <= Math.min(rect.r2, tab.rows - 1); r++) {
      for (let c = rect.c1; c <= Math.min(rect.c2, tab.cols - 1); c++) {
        const cell = tab.cells[key(r, c)];
        ops.push({
          k: 'set',
          tab: tab.id,
          a1: key(r, c),
          f: cell?.f ?? null,
          v: what === 'format' ? undefined : (cell?.v ?? null),
          s: what === 'content' ? undefined : (cell?.s ?? null),
        } as Op);
      }
    }
    return ops;
  }

  undoStep(): void {
    const step = this.undo.pop();
    if (!step) return;
    this.redo.push(step);
    this.emit(step.inverse);
  }

  redoStep(): void {
    const step = this.redo.pop();
    if (!step) return;
    this.undo.push(step);
    this.emit(step.ops);
  }

  clearSelection(): void {
    const rect = norm(this.sel);
    const inverse = this.snapshotRect(rect, 'all');
    const ops: Op[] = [];
    const tab = this.tab();
    for (let r = rect.r1; r <= Math.min(rect.r2, tab.rows - 1); r++) {
      for (let c = rect.c1; c <= Math.min(rect.c2, tab.cols - 1); c++) {
        ops.push({ k: 'set', tab: tab.id, a1: key(r, c), f: null, v: null } as Op);
      }
    }
    this.batch(ops, inverse);
  }

  toggleStyle(flag: 'b' | 'i' | 'u'): void {
    const rect = norm(this.sel);
    const tab = this.tab();
    const inverse = this.snapshotRect(rect, 'format');
    const on = !tab.cells[key(this.anchor.r, this.anchor.c)]?.s?.[flag];
    const ops: Op[] = [{ k: 'style', tab: tab.id, from: refText(rect.r1, rect.c1), to: refText(rect.r2, rect.c2), s: { [flag]: on ? 1 : 0 } as never }];
    this.batch(ops, inverse);
  }

  applyStyle(s: Record<string, unknown>): void {
    const rect = norm(this.sel);
    const inverse = this.snapshotRect(rect, 'format');
    this.batch([{ k: 'style', tab: this.tab().id, from: refText(rect.r1, rect.c1), to: refText(rect.r2, rect.c2), s: s as never }], inverse);
  }

  numberFormat(fmt: string): void {
    const rect = norm(this.sel);
    const tab = this.tab();
    const inverse = this.snapshotRect(rect, 'format');
    const ops: Op[] = [];
    for (let r = rect.r1; r <= Math.min(rect.r2, tab.rows - 1); r++) {
      for (let c = rect.c1; c <= Math.min(rect.c2, tab.cols - 1); c++) {
        if (!tab.cells[key(r, c)]) {
          ops.push({ k: 'style', tab: tab.id, from: key(r, c), s: { fmt } } as Op);
          continue;
        }
        ops.push({ k: 'set', tab: tab.id, a1: key(r, c), v: undefined, f: undefined, s: { ...(tab.cells[key(r, c)].s ?? {}), fmt: fmt || undefined } } as Op);
      }
    }
    this.batch(ops, inverse);
  }

  mergeSelection(): void {
    const rect = norm(this.sel);
    if (rect.r1 === rect.r2 && rect.c1 === rect.c2) return;
    const tab = this.tab();
    this.emit([{ k: 'merge', tab: tab.id, from: refText(rect.r1, rect.c1), to: refText(rect.r2, rect.c2) }]);
  }

  splitSelection(): void {
    const rect = norm(this.sel);
    const tab = this.tab();
    this.emit([{ k: 'unmerge', tab: tab.id, from: `${refText(rect.r1, rect.c1)}:${refText(rect.r2, rect.c2)}` }]);
  }

  freezeHere(): void {
    const tab = this.tab();
    const sel = norm(this.sel);
    this.emit([{ k: 'freeze', tab: tab.id, r: sel.r2, c: sel.c2 }]);
  }

  insertRow(above = true): void {
    const tab = this.tab();
    const at = norm(this.sel).r1 + (above ? 0 : 1);
    this.emit([{ k: 'row-ins', tab: tab.id, at, count: Math.max(1, norm(this.sel).r2 - norm(this.sel).r1 + 1) }]);
    this.rebuildMetrics();
  }

  deleteRow(): void {
    const tab = this.tab();
    const rect = norm(this.sel);
    if (!this.host.confirm(`删除第 ${rect.r1 + 1}-${rect.r2 + 1} 行？`)) return;
    this.emit([{ k: 'row-del', tab: tab.id, at: rect.r1, count: rect.r2 - rect.r1 + 1 }]);
    this.rebuildMetrics();
  }

  insertCol(): void {
    const tab = this.tab();
    const rect = norm(this.sel);
    this.emit([{ k: 'col-ins', tab: tab.id, at: rect.c1, count: rect.c2 - rect.c1 + 1 }]);
    this.rebuildMetrics();
  }

  deleteCol(): void {
    const tab = this.tab();
    const rect = norm(this.sel);
    if (!this.host.confirm(`删除第 ${colName(rect.c1)}-${colName(rect.c2)} 列？`)) return;
    this.emit([{ k: 'col-del', tab: tab.id, at: rect.c1, count: rect.c2 - rect.c1 + 1 }]);
    this.rebuildMetrics();
  }

  sortSelection(desc: boolean): void {
    const tab = this.tab();
    const rect = norm({ ...this.sel, r2: Math.min(this.sel.r2, tab.rows - 1) });
    const rows: Cell[][] = [];
    for (let r = rect.r1; r <= rect.r2; r++) {
      const line: Cell[] = [];
      for (let c = rect.c1; c <= rect.c2; c++) line.push(tab.cells[key(r, c)] ?? {});
      rows.push(line);
    }
    const keyed = rows.map((line, i) => ({ line, key: line[0]?.v ?? '', i }));
    keyed.sort((a, b) => {
      const x = a.key;
      const y = b.key;
      const cmp = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'zh');
      return desc ? -cmp : cmp;
    });
    const inverse = this.snapshotRect(rect, 'all');
    const ops: Op[] = [];
    keyed.forEach((row, i) => {
      row.line.forEach((cell, j) => {
        ops.push({
          k: 'set',
          tab: tab.id,
          a1: key(rect.r1 + i, rect.c1 + j),
          f: cell.f ?? null,
          v: cell.v ?? null,
          s: cell.s ?? null,
        } as Op);
      });
    });
    this.batch(ops, inverse);
  }

  private fillDirection(dir: 'down' | 'right'): void {
    const tab = this.tab();
    const rect = norm(this.sel);
    if (rect.r1 === rect.r2 && rect.c1 === rect.c2) return;
    const ops: Op[] = [];
    const inverse: Op[] = [];
    const src = dir === 'down' ? rect.r1 : rect.c1;
    const limit = dir === 'down' ? rect.r2 : rect.c2;
    for (let i = src + 1; i <= limit; i++) {
      for (let j = dir === 'down' ? rect.c1 : rect.r1; j <= (dir === 'down' ? rect.c2 : rect.r2); j++) {
        const r = dir === 'down' ? i : j;
        const c = dir === 'down' ? j : i;
        const fromR = dir === 'down' ? src : j;
        const fromC = dir === 'down' ? j : src;
        const base = tab.cells[key(fromR, fromC)];
        inverse.push({ k: 'set', tab: tab.id, a1: key(r, c), f: tab.cells[key(r, c)]?.f ?? null, v: tab.cells[key(r, c)]?.v ?? null } as Op);
        ops.push({
          k: 'set',
          tab: tab.id,
          a1: key(r, c),
          f: base?.f ? translateFormula(base.f, r - fromR, c - fromC) : null,
          v: base?.f ? null : (base?.v ?? null),
        } as Op);
      }
    }
    this.batch(ops.slice(0, 5000), inverse.slice(0, 5000));
  }

  private onCopy(e: ClipboardEvent, cut: boolean): void {
    e.preventDefault();
    const tab = this.tab();
    const rect = norm(this.sel);
    const rows: (string | number | boolean | null)[][] = [];
    for (let r = rect.r1; r <= Math.min(rect.r2, tab.rows - 1); r++) {
      const line: (string | number | boolean | null)[] = [];
      for (let c = rect.c1; c <= Math.min(rect.c2, tab.cols - 1); c++) {
        const cell = tab.cells[key(r, c)];
        const v = cell?.v;
        line.push(cell?.f ?? (v && typeof v === 'object' && 'e' in v ? v.e : (v ?? null)));
      }
      rows.push(line);
    }
    e.clipboardData?.setData('text/plain', tableToDelimited(rows, '\t'));
    if (cut) this.clipboard = { rows, cut: rect, doc: tab };
  }

  private onPaste(e: ClipboardEvent): void {
    const data = e.clipboardData?.getData('text/plain') ?? '';
    if (!data) return;
    e.preventDefault();
    const table = parseDelimited(data);
    const tab = this.tab();
    const dest = {
      r1: this.anchor.r,
      c1: this.anchor.c,
      r2: this.anchor.r + table.rows.length - 1,
      c2: this.anchor.c + Math.max(0, ...table.rows.map((r) => r.length)) - 1,
    };
    const ops: Op[] = [
      {
        k: 'paste',
        tab: tab.id,
        to: key(this.anchor.r, this.anchor.c),
        rows: table.rows.map((row) =>
          row.map((v) => {
            const n = v.trim();
            if (n === '') return null;
            if (/^-?\d+(\.\d+)?$/.test(n) && n.replace(/[.-]/g, '').length < 15) return Number(n);
            return v;
          }),
        ),
      } as Op,
    ];
    const inverse = this.snapshotRect(dest, 'all');
    const clip = this.clipboard;
    if (clip?.cut) {
      const src = clip.cut;
      for (let r = src.r1; r <= Math.min(src.r2, tab.rows - 1); r++) {
        for (let c = src.c1; c <= Math.min(src.c2, tab.cols - 1); c++) {
          ops.push({ k: 'set', tab: tab.id, a1: key(r, c), f: null, v: null } as Op);
        }
      }
      inverse.unshift(...this.snapshotRect(src, 'content'));
      this.clipboard = null;
    }
    this.batch(ops, inverse);
  }

  setSelection(rect: Rect, focusCell = true): void {
    this.sel = norm(rect);
    if (focusCell) this.anchor = { r: rect.r1, c: rect.c1 };
    this.scrollIntoView(this.anchor.r, this.anchor.c);
    this.invalidate();
    this.report();
  }

  get selection(): Rect {
    return norm(this.sel);
  }

  get activeCell(): string {
    return refText(this.anchor.r, this.anchor.c);
  }

  setFormulaBar(text: string): void {
    if (!this.host.editable()) return;
    if (this.editor) this.commitEdit();
    const tab = this.tab();
    const { r, c } = this.anchor;
    if (r >= tab.rows || c >= tab.cols) return;
    const prev = tab.cells[key(r, c)];
    const op = this.parseValue(text, r, c);
    const unchanged = (op.f ?? null) === (prev?.f ?? null) && String(op.v ?? '') === String(prev?.v ?? '');
    if (!unchanged) {
      const before: Op = { k: 'set', tab: tab.id, a1: key(r, c), f: prev?.f ?? null, v: prev?.v ?? null } as Op;
      this.record(op, before);
    }
    this.invalidate();
    this.report();
  }

  cellContent(): string {
    const cell = this.tab().cells[key(this.anchor.r, this.anchor.c)];
    if (!cell) return '';
    return cell.f ?? (cell.v === undefined || cell.v === null ? '' : String(cell.v));
  }

  setTab(tabId: string): void {
    this.scrollX = 0;
    this.scrollY = 0;
    this.sel = { r1: 0, c1: 0, r2: 0, c2: 0 };
    this.anchor = { r: 0, c: 0 };
    void tabId;
    this.rebuildMetrics();
    this.invalidate();
    this.report();
  }

  resetHistory(): void {
    this.undo = [];
    this.redo = [];
  }

  get historyDepth(): { undo: number; redo: number } {
    return { undo: this.undo.length, redo: this.redo.length };
  }

  get hoverCell(): { r: number; c: number } | null {
    return this.hover;
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

export function norm(rect: Rect): Rect {
  return {
    r1: Math.min(rect.r1, rect.r2),
    c1: Math.min(rect.c1, rect.c2),
    r2: Math.max(rect.r1, rect.r2),
    c2: Math.max(rect.c1, rect.c2),
  };
}

export function rangeLabel(rect: Rect): string {
  const a = refText(rect.r1, rect.c1);
  const b = refText(rect.r2, rect.c2);
  return a === b ? a : `${a}:${b}`;
}

/** Copies a formula to a new position, moving only relative references. */
export function translateFormula(src: string, dr: number, dc: number): string {
  if (!src.startsWith('=')) return src;
  if (!dr && !dc) return src;
  let out = '';
  let cursor = 1;
  const body = src.slice(1);
  const re = /(\$?)([A-Za-z]{1,3})(\$?)([1-9][0-9]{0,6})/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body))) {
    if (m.index < cursor) continue;
    out += body.slice(cursor, m.index);
    const c = colIndexOf(m[2]);
    const r = Number(m[4]) - 1;
    out += `${m[1] === '$' ? '$' : ''}${m[1] === '$' ? m[2] : colName(c + dc)}${m[3] === '$' ? '$' : ''}${m[3] === '$' ? Number(m[4]) : r + dr + 1}`;
    cursor = m.index + m[0].length;
  }
  return `=${out}${body.slice(cursor)}`;
}

function colIndexOf(name: string): number {
  let n = 0;
  for (const ch of name.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}
