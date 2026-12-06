import { key, refText } from '../src/sheets/a1.js';
import { activeTab, applyOps, getTab, normalizeDoc, type Op, type SheetDoc } from '../src/sheets/doc.js';
import { Calculator } from '../src/sheets/formula/engine.js';
import { NUMBER_FORMATS } from '../src/sheets/format.js';
import { Grid, rangeLabel } from './sheets/grid.js';
import { ListView } from './sheets/list-view.js';

interface Boot {
  id: string;
  title: string;
  rev: number;
  doc: SheetDoc;
  me: { userId: number; name: string; clientId: string };
  owner: boolean;
  canEdit: boolean;
  visibility: 'private' | 'public';
}

interface Peer {
  clientId: string;
  name: string;
  color: string;
  selection: { tab: string; a1: string; to?: string } | null;
}

interface RevisionInfo {
  rev: number;
  label: string;
  source: string;
  cells: number;
  bytes: number;
  created_at: string;
  author: string | null;
}

const root = document.getElementById('sheet-app');
const boot = JSON.parse(document.getElementById('sheet-boot')?.textContent ?? '{}') as Boot;

class SheetApp {
  private doc: SheetDoc;
  private rev = boot.rev;
  private grid!: Grid;
  private pending: Op[] = [];
  private flushTimer = 0;
  private syncing = false;
  private peers: Peer[] = [];
  private source: EventSource | null = null;
  private els: Record<string, HTMLElement> = {};
  private revisions: RevisionInfo[] = [];
  private compareWith = 0;
  private canEdit = boot.canEdit !== false;
  private list!: ListView;

  constructor() {
    this.doc = normalizeDoc(boot.doc);
    recompute(this.doc);
    this.mount();
    this.grid = new Grid(this.els.grid, {
      doc: () => this.doc,
      commit: (ops) => this.commit(ops),
      onCursor: () => this.sendCursor(),
      confirm: (m) => window.confirm(m),
      username: () => boot.me.name,
      peers: () => this.peers,
      editable: () => this.canEdit,
      onLocked: () => this.setStatus('只读表格', 'busy'),
    });
    this.list = new ListView(this.els.list, {
      doc: () => this.doc,
      commit: (ops) => this.commit(ops),
      editable: () => this.canEdit,
      locate: (r, c) => this.locate(r, c),
      status: (text, kind) => this.setStatus(text, kind),
    });
    this.renderTabs();
    this.bindToolbar();
    this.bindWindow();
    this.connect();
    this.loadRevisions();
    this.setStatus(this.canEdit ? '已载入' : '只读', 'ok');
    this.els.status.textContent = `A1 · 版本 v${this.rev} · 在线 1 人`;
    window.addEventListener('sheet:cursor', ((e: CustomEvent) => this.onCursor(e.detail)) as EventListener);
    window.addEventListener('sheet:save-now', () => void this.snapshot());
    // Read-only inspection hook for the automated checks.
    (window as unknown as Record<string, unknown>).__sheet = {
      rev: () => this.rev,
      doc: () => this.doc,
      pending: () => this.pending.length,
      peers: () => this.peers.length,
      saveState: () => this.els.save.textContent,
    };
  }

  // --- chrome -------------------------------------------------------------

  private mount(): void {
    root!.innerHTML = `
<div class="sheet-top">
  <a class="sheet-back" href="/sheets">表格</a>
  <input class="sheet-title" id="st-title" value="${escapeAttr(boot.title)}" maxlength="80"${this.canEdit ? '' : ' readonly'} aria-label="表格名称">
  <span class="sheet-save" id="st-save"></span>
  <div class="sheet-space"></div>
  <div class="sheet-peers" id="st-peers"></div>
  <div class="seg seg-sm" role="tablist" aria-label="视图">
    <button type="button" role="tab" class="on" aria-selected="true" data-view="grid">表格</button>
    <button type="button" role="tab" aria-selected="false" data-view="list">列表</button>
  </div>
  ${
    boot.owner
      ? `<label class="switch sheet-vis" title="公开后任何人都能用链接阅读，内容只读">
           <input type="checkbox" id="st-vis"${boot.visibility === 'public' ? ' checked' : ''}>
           <span class="switch-track" aria-hidden="true"></span>
           <span class="switch-label" id="st-vis-label">${boot.visibility === 'public' ? '公开' : '私密'}</span>
         </label>`
      : boot.visibility === 'public'
        ? '<span class="chip chip-public">公开阅读</span>'
        : ''
  }
  ${
    this.canEdit ? '<button class="tb" data-act="versions">版本</button>' : ''
  }
  <div class="menu-wrap">
    <button class="tb" data-act="menu" aria-haspopup="true" aria-expanded="false" aria-label="更多操作">更多</button>
    <div class="menu" id="st-menu" role="menu" hidden>
      ${
        this.canEdit
          ? `<button data-act="snapshot" role="menuitem">存为版本</button>
      <label class="tb-file menu-item" role="menuitem" tabindex="0">导入 CSV<input type="file" accept=".csv,.tsv,.txt" id="st-import" hidden></label>`
          : ''
      }
      <button data-act="export" role="menuitem">导出 CSV</button>
      ${boot.owner ? '<button data-act="copy" role="menuitem" hidden>复制链接</button>' : ''}
      ${boot.owner ? '<hr><button class="is-danger" data-act="trash" role="menuitem">删除表格</button>' : ''}
    </div>
  </div>
</div>
${
  this.canEdit
    ? `<div class="sheet-toolbar" id="st-toolbar">
  <span class="tb tb-chip" id="fx-name">A1</span>
  <span class="tb-sep"></span>
  <button class="tb" data-cmd="b" title="加粗 ⌘B"><b>B</b></button>
  <button class="tb" data-cmd="i" title="斜体 ⌘I"><i>I</i></button>
  <button class="tb" data-cmd="u" title="下划线 ⌘U"><u>U</u></button>
  <span class="tb-sep"></span>
  <button class="tb" data-cmd="ha-l" title="左对齐">左</button>
  <button class="tb" data-cmd="ha-c" title="居中">中</button>
  <button class="tb" data-cmd="ha-r" title="右对齐">右</button>
  <span class="tb-sep"></span>
  <label class="swatch" style="--sw:#dce9fb" title="填充色"><i></i><input type="color" data-cmd="bg" value="#dce9fb" aria-label="填充色"></label>
  <label class="swatch" style="--sw:#1d1c1a" title="字色"><i></i><input type="color" data-cmd="fg" value="#1d1c1a" aria-label="字色"></label>
  <button class="tb" data-cmd="bg-clear" title="清除填充色">清填充</button>
  <span class="tb-sep"></span>
  <select class="tb" id="st-fmt" aria-label="数字格式">${NUMBER_FORMATS.map(
    (f) => `<option value="${f.code}">${f.label}</option>`,
  ).join('')}</select>
  <select class="tb" id="st-insert" aria-label="插入与结构">
    <option value="">插入 / 结构…</option>
    <option value="row-ins">插入行</option>
    <option value="row-del">删除行</option>
    <option value="col-ins">插入列</option>
    <option value="col-del">删除列</option>
    <option value="merge">合并单元格</option>
    <option value="split">拆分合并</option>
    <option value="freeze">冻结到这里</option>
    <option value="unfreeze">取消冻结</option>
    <option value="sort-asc">按首列升序</option>
    <option value="sort-desc">按首列降序</option>
  </select>
  <span class="tb-sep"></span>
  <button class="tb" data-cmd="undo">撤销</button>
  <button class="tb" data-cmd="redo">重做</button>
</div>
<div class="sheet-fx">
  <span class="fx-label">fx</span>
  <input class="fx-input" id="fx-input" placeholder="输入数值或 =公式（支持 SUM / IF / VLOOKUP / TEXTJOIN …）" spellcheck="false">
</div>`
    : `<div class="sheet-fx">
  <span class="tb tb-chip" id="fx-name">A1</span>
  <span class="fx-label">fx</span>
  <input class="fx-input" id="fx-input" readonly aria-label="单元格内容">
</div>`
}
<div class="sheet-body">
  <div class="sheet-grid" id="st-grid"></div>
  <div class="sheet-list" id="st-list" hidden></div>
  <aside class="sheet-side" id="st-side" hidden></aside>
</div>
<div class="sheet-tabs" id="st-tabs"></div>
<div class="sheet-status" id="st-status" role="status"></div>`;
    for (const id of ['grid', 'list', 'tabs', 'status', 'save', 'peers', 'side', 'title']) {
      this.els[id] = document.getElementById(`st-${id}`)!;
    }
    this.els.fxName = document.getElementById('fx-name')!;
    this.els.fxInput = document.getElementById('fx-input') as unknown as HTMLElement;

    this.els.title.addEventListener('change', () => this.rename());
    document.getElementById('st-insert')?.addEventListener('change', (e) => {
      this.runInsert((e.target as HTMLSelectElement).value);
      (e.target as HTMLSelectElement).value = '';
    });
    document.getElementById('st-fmt')?.addEventListener('change', (e) => {
      this.grid.numberFormat((e.target as HTMLSelectElement).value);
    });
    document.getElementById('st-import')?.addEventListener('change', (e) => this.importCsv(e));
    document.getElementById('st-vis-label') &&
      document.querySelector<HTMLElement>('[data-act="copy"]')?.toggleAttribute('hidden', boot.visibility !== 'public');
    document.getElementById('st-vis')?.addEventListener('change', (e) =>
      this.setVisibility((e.target as HTMLInputElement).checked),
    );
    root!.querySelectorAll('[data-view]').forEach((btn) => {
      btn.addEventListener('click', () => this.setView((btn as HTMLElement).dataset.view!));
    });
    root!.querySelectorAll('[data-act]').forEach((btn) => {
      btn.addEventListener('click', () => this.act((btn as HTMLElement).dataset.act!));
    });
    const fx = document.getElementById('fx-input') as HTMLInputElement;
    fx?.addEventListener('keydown', (e) => {
      if (!this.canEdit) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        this.grid.setFormulaBar(fx.value);
        this.grid.focus();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        fx.value = this.grid.cellContent();
        this.grid.focus();
      }
    });
  }

  private bindToolbar(): void {
    root!.querySelectorAll('[data-cmd]').forEach((btn) => {
      if (btn.tagName === 'INPUT' || btn.tagName === 'SELECT') return;
      btn.addEventListener('click', () => this.cmd((btn as HTMLElement).dataset.cmd!));
    });
    root!.querySelectorAll<HTMLInputElement>('input[type=color][data-cmd]').forEach((input) => {
      input.addEventListener('input', () => {
        input.closest<HTMLElement>('.swatch')?.style.setProperty('--sw', input.value);
        const cmd = input.dataset.cmd!;
        if (cmd === 'bgclear') this.grid.applyStyle({ bg: '' });
        else if (cmd === 'bg') this.grid.applyStyle({ bg: input.value });
        else if (cmd === 'fg') this.grid.applyStyle({ fg: input.value });
      });
    });
  }

  private bindWindow(): void {
    window.addEventListener('beforeunload', () => this.flush(true));
    document.addEventListener('click', (e) => {
      if (!(e.target as HTMLElement).closest('.menu-wrap')) this.menu(false);
    });
    window.addEventListener('site:theme', () => this.grid.refreshPalette());
    const dark = window.matchMedia('(prefers-color-scheme: dark)');
    dark.addEventListener?.('change', () => {
      if (!localStorage.getItem('noline-theme')) this.grid.refreshPalette();
    });
    window.addEventListener('keydown', (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        this.act('versions');
      }
    });
  }

  private cmd(cmd: string): void {
    if (cmd === 'undo') return this.grid.undoStep();
    if (cmd === 'redo') return this.grid.redoStep();
    if (cmd === 'b' || cmd === 'i' || cmd === 'u') return this.grid.toggleStyle(cmd);
    if (cmd === 'ha-l') return this.grid.applyStyle({ ha: 'l' });
    if (cmd === 'ha-c') return this.grid.applyStyle({ ha: 'c' });
    if (cmd === 'ha-r') return this.grid.applyStyle({ ha: 'r' });
    if (cmd === 'bg-clear') return this.grid.applyStyle({ bg: '' });
  }

  private runInsert(action: string): void {
    if (!action) return;
    if (action === 'row-ins') return this.grid.insertRow();
    if (action === 'row-del') return this.grid.deleteRow();
    if (action === 'col-ins') return this.grid.insertCol();
    if (action === 'col-del') return this.grid.deleteCol();
    if (action === 'merge') return this.grid.mergeSelection();
    if (action === 'split') return this.grid.splitSelection();
    if (action === 'freeze') {
      const sel = this.grid.selection;
      return this.commit([{ k: 'freeze', tab: tabId(this.doc), r: sel.r2 + 1, c: sel.c2 + 1 }]);
    }
    if (action === 'unfreeze') return this.commit([{ k: 'freeze', tab: tabId(this.doc), r: 0, c: 0 }]);
    if (action === 'sort-asc') return this.grid.sortSelection(false);
    if (action === 'sort-desc') return this.grid.sortSelection(true);
  }

  private setView(view: string): void {
    const list = view === 'list';
    this.els.grid.hidden = list;
    this.els.list.hidden = !list;
    root!.querySelectorAll<HTMLElement>('[data-view]').forEach((btn) => {
      const on = btn.dataset.view === view;
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-selected', String(on));
    });
    if (list) this.list.show();
    else {
      this.list.hide();
      this.grid.refreshPalette();
      this.grid.focus();
    }
  }

  private locate(r: number, c: number): void {
    this.setView('grid');
    this.grid.setSelection({ r1: r, c1: c, r2: r, c2: c });
  }

  private async setVisibility(visibility: boolean): Promise<void> {
    const res = await this.api<{ ok: boolean; visibility: string }>(
      'POST',
      `/sheets/api/sheets/${boot.id}/visibility`,
      { visibility: visibility ? 'public' : 'private' },
    );
    if (!res?.ok) {
      const box = document.getElementById('st-vis') as HTMLInputElement | null;
      if (box) box.checked = !visibility;
      this.setStatus('无法修改可见性', 'bad');
      return;
    }
    boot.visibility = res.visibility as 'private' | 'public';
    const label = document.getElementById('st-vis-label');
    if (label) label.textContent = visibility ? '公开' : '私密';
    document.querySelector<HTMLElement>('[data-act="copy"]')?.toggleAttribute('hidden', !visibility);
    this.setStatus(visibility ? '已公开，任何人可读' : '已设为私密', 'ok');
  }

  private menu(open?: boolean): void {
    const box = document.getElementById('st-menu');
    const btn = root!.querySelector<HTMLElement>('[data-act="menu"]');
    if (!box || !btn) return;
    const show = open ?? box.hidden;
    box.hidden = !show;
    btn.setAttribute('aria-expanded', String(show));
  }

  private act(action: string): void {
    if (action === 'menu') return this.menu();
    if (action === 'versions') return this.toggleSide();
    if (action === 'snapshot') {
      void this.snapshot();
      return;
    }
    if (action === 'versions' || action === 'snapshot' || action === 'export' || action === 'trash') this.menu(false);
    if (action === 'copy') {
      void navigator.clipboard
        ?.writeText(new URL(`/sheets/${boot.id}`, window.location.href).href)
        .then(() => this.setStatus('链接已复制', 'ok'))
        .catch(() => this.setStatus('请从地址栏复制', 'busy'));
      return;
    }
    if (action === 'export') {
      window.location.href = `/sheets/api/sheets/${boot.id}/export.csv?tab=${encodeURIComponent(tabId(this.doc))}`;
      return;
    }
    if (action === 'trash') {
      if (!window.confirm('删除这个表格？版本快照一起删除。')) return;
      void this.api('POST', `/sheets/api/sheets/${boot.id}/trash`, {}).then(() => {
        window.location.href = '/sheets';
      });
    }
  }

  // --- state + sync -------------------------------------------------------

  /** Tab choice is a view setting when the sheet cannot be written. */
  private selectTab(id: string): void {
    if (this.canEdit) return void this.commit([{ k: 'active', tab: id }]);
    applyOps(this.doc, [{ k: 'active', tab: id }]);
    this.grid.setTab(id);
    this.renderTabs();
    this.list.refresh();
  }

  private commit(ops: Op[]): void {
    if (!ops.length || !this.canEdit) return;
    const result = applyOps(this.doc, ops);
    this.recalc();
    this.pending.push(...ops);
    this.grid.refresh();
    this.renderTabs();
    this.list.refresh();
    this.setStatus(this.canEdit ? '同步中…' : '只读', 'ok');
    this.scheduleFlush();
  }

  private recalc(): void {
    recompute(this.doc);
  }

  private scheduleFlush(): void {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = window.setTimeout(() => this.flush(false), 260);
  }

  private async flush(now: boolean): Promise<void> {
    void now;
    if (this.syncing || !this.pending.length) return;
    const ops = this.pending;
    this.pending = [];
    this.syncing = true;
    try {
      const res = await this.api<{ ok: boolean; rev: number; stale?: boolean; values?: { tab: string; a1: string; f?: string; v?: unknown }[]; error?: string }>(
        'POST',
        `/sheets/api/sheets/${boot.id}/ops`,
        { ops, rev: this.rev, clientId: boot.me.clientId, name: boot.me.name },
      );
      if (res?.ok) {
        this.rev = res.rev;
        if (res.values) this.applyAuthoritative(res.values);
        this.setStatus(`已保存 v${res.rev}`, 'ok');
      } else {
        this.pending.unshift(...ops);
        this.setStatus(res?.error ?? '保存失败，重试中', 'bad');
        this.scheduleFlush();
      }
    } catch {
      this.pending.unshift(...ops);
      this.setStatus('离线，待重连后同步', 'bad');
      this.scheduleFlush();
    } finally {
      this.syncing = false;
    }
  }

  private applyAuthoritative(values: { tab: string; a1: string; f?: string; v?: unknown }[]): void {
    let changed = false;
    for (const item of values) {
      const tab = getTab(this.doc, item.tab);
      if (!tab) continue;
      const cell = tab.cells[item.a1];
      if (!cell) continue;
      if (item.f !== undefined && cell.f !== item.f) {
        cell.f = item.f || undefined;
        changed = true;
      }
      if (item.v !== undefined && cell.v !== item.v) {
        cell.v = item.v as never;
        changed = true;
      }
    }
    if (changed) this.grid.invalidate();
  }

  private connect(): void {
    const url = `/sheets/api/sheets/${boot.id}/events?clientId=${encodeURIComponent(boot.me.clientId)}&name=${encodeURIComponent(boot.me.name)}`;
    this.source = new EventSource(url);
    this.source.addEventListener('ops', (e) => {
      const data = JSON.parse((e as MessageEvent).data) as { ops: Op[]; rev: number };
      applyOps(this.doc, data.ops);
      this.recalc();
      this.rev = Math.max(this.rev, data.rev);
      this.grid.refresh();
      this.renderTabs();
      this.list.refresh();
    });
    this.source.addEventListener('snapshot', () => this.reload());
    this.source.addEventListener('visibility', (e) => {
      const data = JSON.parse((e as MessageEvent).data) as { visibility: string };
      const box = document.getElementById('st-vis') as HTMLInputElement | null;
      if (box) box.checked = data.visibility === 'public';
      this.setStatus(data.visibility === 'public' ? '已公开' : '已设为私密', 'ok');
    });
    this.source.addEventListener('deleted', () => {
      window.location.href = '/sheets';
    });
    this.source.addEventListener('presence', (e) => {
      const data = JSON.parse((e as MessageEvent).data) as { members: Peer[] };
      this.peers = data.members.filter((m) => m.clientId !== boot.me.clientId);
      this.renderPeers();
      this.grid.invalidate();
    });
    this.source.addEventListener('hello', (e) => {
      const data = JSON.parse((e as MessageEvent).data) as { members: Peer[]; rev: number };
      this.peers = data.members.filter((m) => m.clientId !== boot.me.clientId);
      this.rev = Math.max(this.rev, data.rev);
      this.renderPeers();
    });
    this.source.onerror = () => {
      this.setStatus('连接断开，正在重连…', 'bad');
    };
  }

  private async reload(): Promise<void> {
    const res = await this.api<{ doc: SheetDoc; rev: number }>('GET', `/sheets/api/sheets/${boot.id}`);
    if (!res) return;
    this.doc = normalizeDoc(res.doc);
    this.rev = res.rev;
    recompute(this.doc);
    this.grid.resetHistory();
    this.grid.refresh();
    this.renderTabs();
    this.list.refresh();
    this.setStatus(`已同步 v${this.rev}`, 'ok');
  }

  private sendCursor(): void {
    const sel = this.grid.selection;
    this.api('POST', `/sheets/api/sheets/${boot.id}/cursor`, {
      clientId: boot.me.clientId,
      selection: { tab: tabId(this.doc), a1: refText(sel.r1, sel.c1), to: refText(sel.r2, sel.c2) },
    }).catch(() => undefined);
  }

  private onCursor(detail: { a1: string; range: string; cell?: { f?: string; v?: unknown }; stats?: { count: number; sum: number; avg: number; numbers: number; text: number; empty: number } }): void {
    this.els.fxName.textContent = detail.a1;
    const cell = detail.cell as { f?: string; v?: unknown } | undefined;
    const fx = document.getElementById('fx-input') as HTMLInputElement;
    if (document.activeElement !== fx) fx.value = cell?.f ?? (cell?.v === undefined || cell?.v === null ? '' : String(cell.v));
    const s = detail.stats;
    if (!s) return;
    this.els.status.innerHTML = s.count > 1
      ? `选中 ${rangeLabel(this.grid.selection)} · ${s.count} 格 · 数值 ${s.numbers} · 合计 <b>${round(s.sum)}</b> · 均值 <b>${round(s.avg)}</b> · 文本 ${s.text} · 空 ${s.empty}`
      : `${detail.a1} · 版本 v${this.rev} · 在线 ${this.peers.length + 1} 人`;
  }

  // --- tabs / peers / status ---------------------------------------------

  private renderTabs(): void {
    const active = tabId(this.doc);
    this.els.tabs.innerHTML = this.doc.tabs
      .map(
        (t) =>
          `<button class="tab${t.id === active ? ' on' : ''}" data-tab="${encodeURIComponent(t.id)}">${escapeHtml(t.name)}<span class="tab-n">${Object.keys(t.cells).length}</span></button>`,
      )
      .join('')
      + '<button class="tab tab-add" data-add="1">+</button>';
    this.els.tabs.querySelectorAll('[data-tab]').forEach((btn) => {
      const id = decodeURIComponent((btn as HTMLElement).dataset.tab!);
      btn.addEventListener('click', () => this.selectTab(id));
      btn.addEventListener('dblclick', () => {
        const name = window.prompt('标签页名称', this.doc.tabs.find((t) => t.id === id)?.name ?? '');
        if (name) this.commit([{ k: 'tab-rename', tab: id, name }]);
      });
    });
    this.els.tabs.querySelector('[data-add]')?.addEventListener('click', () => {
      this.commit([{ k: 'tab-add', name: `Sheet${this.doc.tabs.length + 1}` }]);
    });
    this.els.tabs.querySelector('[data-add]')?.toggleAttribute('hidden', !this.canEdit);
  }

  private renderPeers(): void {
    this.els.peers.innerHTML = this.peers
      .slice(0, 4)
      .map((p) => `<span class="peer" style="--peer:${p.color}" title="${escapeAttr(p.name)}">${escapeHtml(p.name.slice(0, 2))}</span>`)
      .join('');
  }

  private setStatus(text: string, kind: 'ok' | 'busy' | 'bad'): void {
    this.els.save.textContent = text;
    this.els.save.dataset.kind = kind;
  }

  // --- versions -----------------------------------------------------------

  private toggleSide(): void {
    const open = this.els.side.hidden;
    this.els.side.hidden = !open;
    if (open) this.renderSide();
  }

  private async loadRevisions(): Promise<void> {
    const res = await this.api<{ revisions: RevisionInfo[] }>('GET', `/sheets/api/sheets/${boot.id}/revisions`);
    this.revisions = res?.revisions ?? [];
    if (!this.els.side.hidden) this.renderSide();
  }

  private renderSide(): void {
    const sel = this.revisions.find((r) => r.rev === this.compareWith);
    this.els.side.innerHTML = `<header><strong>版本管理</strong><button class="tb" data-close="1">收起</button></header>
<div class="side-actions">
  <button class="tb" data-snap="1">存为命名版本</button>
  ${sel ? `<button class="tb" data-diff="${sel.rev}">对比 v${sel.rev}</button>` : ''}
</div>
<ul class="revs">
${this.revisions
  .map(
    (r) => `<li class="${r.rev === this.compareWith ? 'on' : ''}${r.rev === this.rev ? ' head' : ''}">
    <button data-pick="${r.rev}"><b>v${r.rev}</b> <span class="src-${r.source}">${sourceLabel(r.source)}</span> ${escapeHtml(r.label || '')}</button>
    <small>${escapeHtml(r.created_at)} · ${r.cells} 格 · ${(r.bytes / 1024).toFixed(1)} KB${r.author ? ` · ${escapeHtml(r.author)}` : ''}</small>
    <div class="rev-acts">
      <button class="lnk" data-restore="${r.rev}">回滚</button>
      <button class="lnk" data-diff="${r.rev}">与当前对比</button>
    </div>
  </li>`,
  )
  .join('') || '<li class="muted">还没有历史版本。</li>'}
</ul>
<div class="diff" id="st-diff"></div>`;
    this.els.side.querySelector('[data-close]')?.addEventListener('click', () => {
      this.els.side.hidden = true;
    });
    this.els.side.querySelector('[data-snap]')?.addEventListener('click', () => this.snapshot());
    this.els.side.querySelectorAll('[data-pick]').forEach((b) =>
      b.addEventListener('click', () => {
        this.compareWith = Number((b as HTMLElement).dataset.pick);
        this.renderSide();
      }),
    );
    this.els.side.querySelectorAll('[data-diff]').forEach((b) =>
      b.addEventListener('click', () => this.showDiff(Number((b as HTMLElement).dataset.diff))),
    );
    this.els.side.querySelectorAll('[data-restore]').forEach((b) =>
      b.addEventListener('click', () => this.restore(Number((b as HTMLElement).dataset.restore))),
    );
  }

  private async snapshot(): Promise<void> {
    const label = window.prompt('给当前版本起个名字（可选）', '') ?? '';
    await this.api('POST', `/sheets/api/sheets/${boot.id}/snapshot`, {
      label,
      clientId: boot.me.clientId,
      name: boot.me.name,
    });
    await this.loadRevisions();
    this.renderSide();
    this.els.side.hidden = false;
    this.setStatus(`已存版本 v${this.rev}`, 'ok');
  }

  private async restore(rev: number): Promise<void> {
    if (!window.confirm(`回滚到 v${rev}？当前内容会先存成一个版本。`)) return;
    await this.flush(false);
    await this.api('POST', `/sheets/api/sheets/${boot.id}/restore`, {
      rev,
      clientId: boot.me.clientId,
      name: boot.me.name,
    });
    await this.reload();
    await this.loadRevisions();
    this.renderSide();
  }

  private async showDiff(rev: number): Promise<void> {
    const res = await this.api<{
      ok: boolean;
      diff?: { cells: { tab: string; a1: string; kind: string; before: string; after: string }[]; counts: Record<string, number>; structural: string[]; truncated: boolean };
    }>('GET', `/sheets/api/sheets/${boot.id}/diff?from=${rev}`);
    const box = document.getElementById('st-diff');
    if (!box || !res?.diff) return;
    const d = res.diff;
    box.innerHTML = `<h4>v${rev} → 当前</h4>
<p class="muted">新增 ${d.counts.add ?? 0} · 修改 ${d.counts.chg ?? 0} · 删除 ${d.counts.del ?? 0}${d.truncated ? '（已截断）' : ''}</p>
${d.structural.length ? `<ul class="struct">${d.structural.map((s) => `<li>${escapeHtml(s)}</li>`).join('')}</ul>` : ''}
<table><thead><tr><th>位置</th><th>旧</th><th>新</th></tr></thead><tbody>
${d.cells
  .map(
    (c) =>
      `<tr class="d-${c.kind}"><td>${escapeHtml(c.tab)}!${escapeHtml(c.a1)}</td><td>${escapeHtml(c.before)}</td><td>${escapeHtml(c.after)}</td></tr>`,
  )
  .join('')}
</tbody></table>`;
  }

  private async rename(): Promise<void> {
    const title = (this.els.title as HTMLInputElement).value.trim();
    if (!title) return;
    await this.api('POST', `/sheets/api/sheets/${boot.id}/rename`, { title });
    document.title = `${title} · 工作台`;
  }

  private async importCsv(e: Event): Promise<void> {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (!file) return;
    const text = await file.text();
    const rows = splitRows(text);
    this.commit([{ k: 'paste', tab: tabId(this.doc), to: key(this.grid.selection.r1, this.grid.selection.c1), rows } as Op]);
    (e.target as HTMLInputElement).value = '';
  }

  private async api<T>(method: string, url: string, body?: unknown): Promise<T | null> {
    const res = await fetch(url, {
      method,
      headers: body ? { 'content-type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok && res.status !== 409) return null;
    return (await res.json().catch(() => null)) as T | null;
  }
}

function tabId(doc: SheetDoc): string {
  return activeTab(doc).id;
}

function sourceLabel(source: string): string {
  return source === 'manual' ? '手动' : source === 'restore' ? '回滚' : source === 'import' ? '导入' : '自动';
}

function round(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(4).replace(/0+$/, '').replace(/\.$/, '');
}

/** CSV/TSV to a paste-shaped matrix, typing numbers so totals work right away. */
function splitRows(text: string): (string | number | boolean | null)[][] {
  const body = text.replace(/^﻿/, '');
  const delim = (body.split('\n', 1)[0].match(/\t/g) ?? []).length > 0 ? '\t' : ',';
  return body
    .replace(/\r/g, '')
    .split('\n')
    .filter((line, i, all) => line !== '' || i < all.length - 1)
    .map((line) => splitLine(line, delim).map((v) => (v === '' ? null : /^\d+(\.\d+)?$/.test(v) && v.length < 15 ? Number(v) : v)));
}

function splitLine(line: string, delim: string): string[] {
  const out: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
      continue;
    }
    if (ch === '"') quoted = true;
    else if (ch === delim) {
      out.push(field);
      field = '';
    } else field += ch;
  }
  out.push(field);
  return out;
}

function escapeHtml(s: string): string {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}

function escapeAttr(s: string): string {
  return escapeHtml(s).replace(/'/g, '&#39;');
}

/** Full pass keeps both engines identical; touch() only pays off past a few thousand formulas. */
function recompute(doc: SheetDoc): void {
  new Calculator(doc).recomputeAll();
}

new SheetApp();
