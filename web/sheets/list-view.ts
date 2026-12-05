import { colName, key, parseKey, refText } from '../../src/sheets/a1.js';
import { activeTab, type Op, type SheetDoc, type SheetTab } from '../../src/sheets/doc.js';
import { formatValue } from '../../src/sheets/format.js';
import { isError } from '../../src/sheets/formula/types.js';

export interface ListHost {
  doc(): SheetDoc;
  commit(ops: Op[]): void;
  editable(): boolean;
  /** Jump to the grid with this cell selected. */
  locate(row: number, col: number): void;
  status(text: string, kind: 'ok' | 'busy' | 'bad'): void;
}

interface Field {
  col: number;
  name: string;
}

interface Record {
  row: number;
  values: (string | number | boolean | null)[];
}

const PAGE = 30;
const CLOSED = -1;
const NEW = -2;
const MAX_FIELDS = 40;
const SCAN_ROWS = 5000;

/**
 * Row-oriented management of a sheet: the first populated row becomes the field
 * names and every later row is a record. All writes go through the same op
 * channel as the grid, so versions and live sync keep working.
 */
export class ListView {
  private fields: Field[] = [];
  private records: Record[] = [];
  private query = '';
  private sortCol = -1;
  private sortDesc = false;
  private shown = PAGE;
  private open = CLOSED;
  private mounted = false;
  private headerRow = 0;

  constructor(private root: HTMLElement, private host: ListHost) {}

  private tab(): SheetTab {
    return activeTab(this.host.doc());
  }

  show(): void {
    this.rebuild();
    if (!this.mounted) {
      this.root.innerHTML = chrome();
      this.bind();
      this.mounted = true;
    }
    this.root.hidden = false;
    this.render();
  }

  hide(): void {
    this.root.hidden = true;
    this.open = -1;
  }

  /** Called when the grid or another peer changed the document. */
  refresh(): void {
    if (this.root.hidden) return;
    this.rebuild();
    this.render();
  }

  private rebuild(): void {
    const tab = this.tab();
    const used = new Map<number, number>();
    for (const k of Object.keys(tab.cells)) {
      const at = parseKey(k);
      if (!at || at.r >= SCAN_ROWS) continue;
      if (!used.has(at.c)) used.set(at.c, at.r);
      else used.set(at.c, Math.min(used.get(at.c)!, at.r));
    }
    const cols = [...used.keys()].sort((a, b) => a - b).slice(0, MAX_FIELDS);
    const headerRow = cols.length ? Math.min(...cols.map((c) => used.get(c)!)) : 0;
    this.fields = cols.map((c) => {
      const raw = tab.cells[key(headerRow, c)]?.v;
      const name = typeof raw === 'string' && raw.trim() ? raw.trim() : `列 ${colName(c)}`;
      return { col: c, name: name.slice(0, 60) };
    });

    const records: Record[] = [];
    for (let r = headerRow + 1; r < Math.min(tab.rows, SCAN_ROWS); r++) {
      const values = this.fields.map((f) => display(tab, r, f.col));
      if (values.some((v) => v !== '' && v !== null && v !== undefined)) {
        records.push({ row: r, values });
      }
    }
    this.records = records;
    this.headerRow = headerRow;
  }

  private visible(): Record[] {
    const q = this.query.trim().toLowerCase();
    let rows = q
      ? this.records.filter((rec) => rec.values.some((v) => String(v).toLowerCase().includes(q)))
      : this.records;
    if (this.sortCol >= 0) {
      const i = this.fields.findIndex((f) => f.col === this.sortCol);
      if (i >= 0) rows = [...rows].sort((a, b) => cmp(a.values[i], b.values[i]) * (this.sortDesc ? -1 : 1));
    }
    return rows;
  }

  private bind(): void {
    const search = this.q<HTMLDivElement>('[data-search]');
    const box = search.querySelector('input') as HTMLInputElement;
    box.addEventListener('input', () => {
      this.query = box.value;
      this.shown = PAGE;
      this.render();
    });
    this.q<HTMLElement>('[data-new]').addEventListener('click', () => this.openRecord(NEW));
    const sort = this.q<HTMLSelectElement>('[data-sort]');
    sort.addEventListener('change', () => {
      const col = Number(sort.value);
      this.sortCol = Number.isFinite(col) && col >= 0 ? col : -1;
      this.render();
    });
    this.q<HTMLElement>('[data-order]').addEventListener('click', () => {
      if (this.sortCol < 0) this.sortCol = this.fields[0]?.col ?? -1;
      this.sortDesc = !this.sortDesc;
      this.render();
    });
    this.q<HTMLElement>('[data-refresh]').addEventListener('click', () => {
      this.shown = PAGE;
      this.rebuild();
      this.render();
    });
    const more = this.q<HTMLElement>('[data-more]');
    new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting) && this.shown < this.visible().length) {
        this.shown += PAGE;
        this.render();
      }
    }).observe(more);
  }

  private render(): void {
    const rows = this.visible();
    const slice = rows.slice(0, this.shown);
    const sort = this.q<HTMLSelectElement>('[data-sort]');
    if (sort.options.length !== this.fields.length + 1) {
      sort.innerHTML = `<option value="-1">原始顺序</option>${this.fields
        .map((f) => `<option value="${f.col}">${escapeHtml(f.name)}</option>`)
        .join('')}`;
    }
    sort.value = String(this.sortCol);
    this.q<HTMLElement>('[data-order]').textContent = this.sortDesc ? '降序' : '升序';
    this.q<HTMLButtonElement>('[data-order]').disabled = this.sortCol < 0;
    const list = this.q<HTMLElement>('[data-list]');
    const canEdit = this.host.editable();
    this.q<HTMLElement>('[data-count]').textContent = `${rows.length} 条记录 · ${this.fields.length} 个字段`;
    this.q<HTMLElement>('[data-new]').hidden = !canEdit;

    const head = `<li class="rec rec-head">${this.fields
      .slice(0, 5)
      .map((f) => `<button class="rec-th" data-col="${f.col}">${escapeHtml(f.name)}${this.sortCol === f.col ? (this.sortDesc ? ' ↓' : ' ↑') : ''}</button>`)
      .join('')}</li>`;

    const body = slice
      .map(
        (rec, i) => `<li class="rec" data-row="${rec.row}">
  <button class="rec-main" data-open="${rec.row}">
    <span class="rec-no">${i + 1}</span>
    <span class="rec-primary">${escapeHtml(String(rec.values[0] ?? ''))}</span>
    <span class="rec-fields">${rec.values
      .slice(1, 5)
      .map((v, j) => `<span><em>${escapeHtml(this.fields[j + 1]?.name ?? '')}</em> ${escapeHtml(String(v ?? ''))}</span>`)
      .join('')}</span>
  </button>
  <span class="rec-go" aria-hidden="true">›</span>
  ${canEdit ? `<span class="rec-acts"><button class="btn btn-quiet" data-open="${rec.row}">编辑</button><button class="btn btn-quiet" data-goto="${rec.row}">定位</button></span>` : ''}
</li>`,
      )
      .join('');

    const empty = `<li class="rec-empty">
    <svg viewBox="0 0 96 64" width="96" height="64" aria-hidden="true"><rect x="8" y="10" width="80" height="44" rx="7" class="art-line"/><path d="M8 24h80M8 38h80M26 24v30" class="art-line"/></svg>
    <p>${
      this.query
        ? '没有匹配的记录。'
        : this.host.editable()
          ? '这个工作表还没有记录，点「新建记录」添加第一条。'
          : '这个表格还没有内容。'
    }</p>
  </li>`;

    list.innerHTML = rows.length ? `${head}${body}` : empty;

    this.q<HTMLElement>('[data-more]').hidden = this.shown >= rows.length;
    this.q<HTMLElement>('[data-more]').textContent = `已显示 ${slice.length} / ${rows.length} 条`;
    list.querySelectorAll('[data-open]').forEach((b) =>
      b.addEventListener('click', () => this.openRecord(Number((b as HTMLElement).dataset.open))),
    );
    list.querySelectorAll('[data-goto]').forEach((b) =>
      b.addEventListener('click', () => this.host.locate(Number((b as HTMLElement).dataset.goto), this.fields[0]?.col ?? 0)),
    );
    list.querySelectorAll('[data-col]').forEach((b) =>
      b.addEventListener('click', () => {
        const col = Number((b as HTMLElement).dataset.col);
        this.sortDesc = this.sortCol === col ? !this.sortDesc : false;
        this.sortCol = col;
        this.render();
      }),
    );
    this.renderPanel();
  }

  /** -1 closes the panel, -2 opens it in "new record" mode. */
  private openRecord(row: number): void {
    this.open = row;
    this.renderPanel();
    if (row !== CLOSED) this.q<HTMLElement>('[data-panel] input')?.focus();
  }

  private renderPanel(): void {
    const panel = this.q<HTMLElement>('[data-panel]');
    if (this.open === CLOSED) {
      panel.hidden = true;
      panel.innerHTML = '';
      return;
    }
    const rec = this.open === NEW ? undefined : this.records.find((r) => r.row === this.open);
    const tab = this.tab();
    const canEdit = this.host.editable();
    panel.hidden = false;
    panel.innerHTML = `<header><h3>${rec ? `记录 ${rec.row + 1}` : '新建记录'}</h3><button class="btn btn-quiet" data-close>完成</button></header>
<div class="rec-form">
  ${this.fields
    .map((f, i) => {
      const cell = rec ? tab.cells[key(rec.row, f.col)] : undefined;
      const raw = rec ? rec.values[i] : '';
      const formula = cell?.f;
      return `<label class="fld${formula ? ' is-formula' : ''}">
    <span>${escapeHtml(f.name)}</span>
    <input data-f="${f.col}" value="${escapeAttr(String(raw ?? ''))}"${formula ? ' readonly' : ''} inputmode="${typeof raw === 'number' ? 'decimal' : 'text'}">
    ${formula ? `<small>公式 <code>${escapeHtml(formula)}</code></small>` : ''}
  </label>`;
    })
    .join('')}
</div>
<footer class="rec-foot">
  ${
    canEdit
      ? `${rec ? `<button class="btn btn-primary" data-save>保存</button>
  <button class="btn btn-quiet btn-danger" data-del>删除记录</button>` : `<button class="btn btn-primary" data-append>添加记录</button>`}`
      : '<p class="muted">只读表格，登录作者账号后可编辑。</p>'
  }
  <button class="btn btn-quiet" data-here>在表格中查看</button>
</footer>`;
    panel.querySelector('[data-close]')?.addEventListener('click', () => this.openRecord(CLOSED));
    panel.querySelector('[data-here]')?.addEventListener('click', () =>
      this.host.locate(this.open >= 0 ? this.open : this.headerRow, this.fields[0]?.col ?? 0),
    );
    panel.querySelectorAll<HTMLInputElement>('.fld input:not([readonly])').forEach((input) =>
      input.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        const target = this.open === NEW ? panel.querySelector('[data-append]') : panel.querySelector('[data-save]');
        (target as HTMLElement | null)?.click();
      }),
    );
    panel.querySelector('[data-save]')?.addEventListener('click', () => this.save());
    panel.querySelector('[data-append]')?.addEventListener('click', () => this.append());
    panel.querySelector('[data-del]')?.addEventListener('click', () => this.remove());
  }

  private save(): void {
    const rec = this.records.find((r) => r.row === this.open);
    if (!rec) return;
    const tab = this.tab();
    const ops: Op[] = [];
    this.fields.forEach((f, i) => {
      const input = this.q<HTMLElement>(`[data-f="${f.col}"]`) as HTMLInputElement;
      if (!input || input.readOnly) return;
      const cell = tab.cells[key(rec.row, f.col)];
      if (cell?.f) return;
      const next = this.fieldValue(i);
      if (sameValue(cell?.v, next)) return;
      ops.push({ k: 'set', tab: tab.id, a1: refText(rec.row, f.col), v: next });
    });
    if (!ops.length) {
      this.host.status('没有改动', 'ok');
      return;
    }
    this.host.commit(ops);
    this.rebuild();
    this.render();
    this.host.status(`已保存 ${ops.length} 个字段`, 'ok');
  }

  private append(): void {
    const tab = this.tab();
    const last = this.records.length ? this.records[this.records.length - 1].row : this.headerRow;
    const at = last + 1;
    const values = this.fields.map((_, i) => this.fieldValue(i));
    this.host.commit([
      {
        k: 'paste',
        tab: tab.id,
        to: refText(at, this.fields[0]?.col ?? 0),
        rows: [values.map((v) => v ?? null)],
      } as Op,
    ]);
    this.rebuild();
    this.open = at;
    this.render();
  }

  private remove(): void {
    const rec = this.records.find((r) => r.row === this.open);
    if (!rec) return;
    if (!window.confirm(`删除记录 ${rec.row + 1}？公式引用会自动修正，也可以用撤销恢复。`)) return;
    this.host.commit([{ k: 'row-del', tab: this.tab().id, at: rec.row, count: 1 }]);
    this.open = CLOSED;
    this.rebuild();
    this.render();
    this.host.status('记录已删除', 'ok');
  }

  /** Current form value for field i, typed the way the grid would type it. */
  private fieldValue(i: number): string | number | boolean | null {
    const input = this.root.querySelector<HTMLInputElement>(`[data-f="${this.fields[i].col}"]`);
    if (!input) return null;
    const text = input.value;
    if (text === '') return null;
    if (text === 'TRUE' || text === 'FALSE') return text === 'TRUE';
    const n = Number(text);
    return !Number.isNaN(n) && /^\s*-?\d+(\.\d+)?\s*$/.test(text) ? n : text;
  }

  private q<T extends HTMLElement>(sel: string): T {
    return this.root.querySelector<T>(sel)!;
  }
}

function display(tab: SheetTab, r: number, c: number): string | number | boolean | null {
  const cell = tab.cells[key(r, c)];
  if (!cell) return '';
  const v = cell.v;
  if (v === undefined || v === null) return '';
  if (isError(v)) return v.e;
  return formatValue(v, cell.s?.fmt ?? '');
}

function sameValue(a: unknown, b: string | number | boolean | null): boolean {
  if (a === undefined || a === null) return b === null || b === '';
  if (typeof a === 'object') return false;
  return a === b || String(a) === String(b);
}

function cmp(a: unknown, b: unknown): number {
  const na = Number(a);
  const nb = Number(b);
  if (a !== '' && b !== '' && !Number.isNaN(na) && !Number.isNaN(nb)) return na - nb;
  return String(a ?? '').localeCompare(String(b ?? ''), 'zh-Hans-CN', { numeric: true });
}

function chrome(): string {
  return `<div class="rec-toolbar">
  <div class="rec-search" data-search><input type="search" placeholder="搜索记录" aria-label="搜索记录"></div>
  <label class="rec-sort">排序
    <select data-sort><option value="-1">原始顺序</option></select>
  </label>
  <button class="btn btn-quiet" data-order>升序 / 降序</button>
  <button class="btn btn-quiet" data-refresh>刷新</button>
  <span class="rec-count" data-count></span>
  <button class="btn btn-primary" data-new>新建记录</button>
</div>
<div class="rec-layout">
  <ul class="reclist" data-list></ul>
  <aside class="rec-panel" data-panel hidden></aside>
</div>
<div class="rec-more" data-more hidden></div>`;
}

function escapeHtml(s: string): string {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}

function escapeAttr(s: string): string {
  return escapeHtml(s).replace(/'/g, '&#39;');
}
