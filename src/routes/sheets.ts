import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import type { Context } from 'hono';
import { streamSSE } from 'hono/streaming';
import { getCookie } from 'hono/cookie';
import type { AppEnv } from '../types.js';
import { SESSION_COOKIE, verifySession } from '../auth.js';
import { escapeHtml } from '../lib/escape.js';
import { sheetsLayout } from '../app-shell.js';
import { getUserById, userCount } from '../db.js';
import {
  accessFor,
  createSheet,
  getSheet,
  listPublicSheets,
  listRevisions,
  listSheets,
  readDoc,
  renameSheet,
  revisionDoc,
  setSheetVisibility,
  sheetStats,
  trashSheet,
  type SheetRow,
  type SheetSummary,
  type Visibility,
} from '../sheets/store.js';
import { applyToSheet, restoreSheet, snapshotSheet } from '../sheets/service.js';
import { diffDocs } from '../sheets/diff.js';
import { buildTemplate, TEMPLATES } from '../sheets/templates.js';
import { docFromTable, parseDelimited, tableFromDoc, tableToDelimited } from '../sheets/csv.js';
import { normalizeDoc, type Op, type SheetDoc } from '../sheets/doc.js';
import {
  broadcast,
  heartbeat,
  liveCount,
  setSelection,
  subscribe,
  type Member,
  type ServerEvent,
} from '../sheets/live.js';

export const sheetsRoutes = new Hono<AppEnv>();

/**
 * The spreadsheet lives on the public front-end: pages resolve the session
 * themselves so a public sheet can be read without ever signing in.
 */
function sessionUser(c: Context<AppEnv>): number | null {
  const token = getCookie(c, SESSION_COOKIE);
  return token ? verifySession(token) : null;
}

function loginUrl(next: string): string {
  return '/admin/login?next=' + encodeURIComponent(next);
}

function sheetPath(id: string): string {
  return `/sheets/${encodeURIComponent(id)}`;
}

interface Access {
  row: SheetRow;
  canView: boolean;
  canEdit: boolean;
  userId: number | null;
}

function resolve(c: Context<AppEnv>, id: string): Access | null {
  const row = getSheet(id);
  if (!row) return null;
  const userId = sessionUser(c);
  return { row, userId, ...accessFor(row, userId) };
}

// --- pages -----------------------------------------------------------------

sheetsRoutes.get('/sheets', (c) => {
  if (userCount() === 0) return c.redirect('/admin/setup');
  const userId = sessionUser(c);
  const q = (c.req.query('q') ?? '').trim();
  const scope = c.req.query('scope') === 'public' ? 'public' : userId !== null ? 'mine' : 'public';

  const mine: SheetSummary[] = userId !== null ? listSheets(userId, q || undefined) : [];
  const shared: (SheetSummary & { owner: string })[] = listPublicSheets(q || undefined);
  const stats = sheetStats();

  const tabs = userId !== null
    ? `<div class="seg" role="tablist">
         <a role="tab" aria-selected="${scope === 'mine'}" class="${scope === 'mine' ? 'on' : ''}" href="/sheets${q ? `?q=${encodeURIComponent(q)}` : ''}">我的表格<span>${mine.length}</span></a>
         <a role="tab" aria-selected="${scope === 'public'}" class="${scope === 'public' ? 'on' : ''}" href="/sheets?scope=public${q ? `&q=${encodeURIComponent(q)}` : ''}">公开表格<span>${shared.length}</span></a>
       </div>`
    : `<div class="seg" role="tablist"><span role="tab" class="on" aria-selected="true">公开表格<span>${shared.length}</span></span></div>`;

  const create = userId !== null
    ? `<div class="ws-actions">
         <form method="post" action="/sheets/import" enctype="multipart/form-data" class="inline-file">
           <label class="btn"><span>导入 CSV</span><input type="file" name="file" accept=".csv,.tsv,.txt" hidden></label>
           <button type="submit" class="visually-hidden">提交导入</button>
         </form>
         <button class="btn btn-primary" id="new-sheet">新建表格</button>
       </div>`
    : `<div class="ws-actions"><a class="btn btn-primary" href="${loginUrl('/sheets')}">登录后建表格</a></div>`;

  const templates = userId !== null
    ? `<div class="tpl-row">
        ${TEMPLATES.map(
          (t) =>
            `<button class="tpl" data-tpl="${escapeHtml(t.id)}"><strong>${escapeHtml(t.name)}</strong><span>${escapeHtml(t.hint)}</span><span class="tpl-go">用此模板</span></button>`,
        ).join('')}
       </div>`
    : '';

  const rows =
    scope === 'public'
      ? shared.map((s) => docRow(s, s.owner, false)).join('')
      : mine.map((s) => docRow(s, null, true)).join('');

  const empty =
    scope === 'public'
      ? `<li class="docempty">
           <svg viewBox="0 0 96 64" width="96" height="64" aria-hidden="true"><rect x="6" y="6" width="84" height="52" rx="7" class="art-line"/><path d="M6 20h84M34 20v38M62 20v38M6 39h84" class="art-line"/></svg>
           <p>还没有人公开表格。</p><a class="btn btn-quiet" href="/">回到首页看看文章</a>
         </li>`
      : `<li class="docempty">
           <svg viewBox="0 0 96 64" width="96" height="64" aria-hidden="true"><rect x="6" y="6" width="84" height="52" rx="7" class="art-line"/><path d="M6 20h84M34 20v38M62 20v38M6 39h84" class="art-line"/><path d="M40 30h16M48 22v16" class="art-accent"/></svg>
           <p>${q ? '没有匹配的表格。' : '还没有表格，从上面的模板开始，或导入一个 CSV。'}</p>
         </li>`;

  return c.html(
    sheetsLayout(
      '表格',
      `<div class="ws-page">
  <div class="ws-head">
    <div><h1>表格</h1><p class="ws-sub">手写公式内核的在线表格：${stats.sheets} 个表格 · ${stats.revisions} 个版本 · ${(stats.bytes / 1024).toFixed(0)} KB 快照。</p></div>
    ${create}
  </div>
  ${templates}
  <div class="ws-tools">
    ${tabs}
    <form method="get" class="search">
      ${scope === 'public' ? '<input type="hidden" name="scope" value="public">' : ''}
      <input type="search" name="q" value="${escapeHtml(q)}" placeholder="搜索表格名称" aria-label="搜索表格名称">
    </form>
  </div>
  <ul class="doclist">${rows || empty}</ul>
  ${userId === null ? '<p class="ws-note">公开表格无需登录即可阅读，编辑需要登录。</p>' : ''}
</div>
<script type="module" src="/js/web/list.js"></script>`,
      { active: 'sheets', authed: userId !== null },
    ),
  );
});

function docRow(s: SheetSummary, owner: string | null, editable: boolean): string {
  const live = liveCount(s.id);
  const meta = [
    s.tabs.length ? `${s.tabs.length} 个工作表` : '空表格',
    `${s.cells} 格`,
    `v${s.rev}`,
    owner ? `${owner} · ` + s.updated_at.slice(0, 10) : s.updated_at.slice(0, 10),
  ];
  return `<li class="docrow${s.visibility === 'public' ? ' is-public' : ''}" data-id="${escapeHtml(s.id)}">
  <a class="docmain" href="${sheetPath(s.id)}">
    <span class="doctype" aria-hidden="true"><svg viewBox="0 0 20 20" width="20" height="20"><rect x="2" y="3" width="16" height="14" rx="3" class="art-line"/><path d="M2 8h16M9 8v9" class="art-line"/></svg></span>
    <span class="doctext"><strong>${escapeHtml(s.title)}</strong><span class="docmeta">${meta.map(escapeHtml).join('<i>·</i>')}</span></span>
  </a>
  <span class="docchips">
    ${live ? `<span class="chip chip-live">${live} 人在线</span>` : ''}
    ${editable ? '' : s.visibility === 'public' ? '<span class="chip chip-public">公开阅读</span>' : ''}
  </span>
  ${
    editable
      ? `<label class="switch" title="公开后任何人可读"><input type="checkbox" data-vis="${escapeHtml(s.id)}"${s.visibility === 'public' ? ' checked' : ''}><span class="switch-track" aria-hidden="true"></span><span class="switch-label">公开</span></label>
   <span class="docacts">
     <a class="btn btn-quiet" href="${sheetPath(s.id)}/history">版本</a>
     <a class="btn btn-quiet" href="/sheets/api/sheets/${encodeURIComponent(s.id)}/export.csv">导出 CSV</a>
     <button class="btn btn-quiet btn-danger" data-del="${escapeHtml(s.id)}">删除</button>
   </span>`
      : `<span class="docacts"><a class="btn btn-quiet" href="/sheets/api/sheets/${encodeURIComponent(s.id)}/export.csv">导出 CSV</a></span>`
  }
</li>`;
}

sheetsRoutes.get('/sheets/:id', (c) => {
  const id = c.req.param('id');
  const hit = resolve(c, id);
  if (!hit) return c.redirect('/sheets');
  if (!hit.canView) {
    if (hit.userId === null) return c.redirect(loginUrl(sheetPath(id)));
    return c.html(
      sheetsLayout('无法访问', `<div class="ws-page"><h1>这个表格是私密的</h1><p class="ws-sub">只有作者本人能打开。<a href="/sheets">回到表格列表</a></p></div>`, {
        active: 'sheets',
        authed: true,
      }),
      403,
    );
  }

  const doc = readDoc(id) ?? normalizeDoc(null);
  const me = hit.userId;
  const boot = {
    id,
    title: hit.row.title,
    rev: hit.row.rev,
    doc,
    visibility: hit.row.visibility,
    canEdit: hit.canEdit,
    me: {
      userId: me ?? 0,
      name: me !== null ? getUserById(me)?.username ?? `用户 ${me}` : '访客',
      clientId: crypto.randomUUID(),
    },
    owner: hit.canEdit,
  };

  return c.html(
    sheetsLayout(
      hit.row.title,
      `<div id="sheet-app" class="sheet-shell" data-sheet="${escapeHtml(id)}"></div>
<script id="sheet-boot" type="application/json">${JSON.stringify(boot).replace(/</g, '\\u003c')}</script>
<noscript>${staticTable(doc)}</noscript>
<script type="module" src="/js/web/sheet.js"></script>`,
      { active: 'sheets', full: true, bodyClass: hit.canEdit ? 'wb-sheet' : 'wb-sheet read-only', authed: me !== null },
    ),
  );
});

/** Server-rendered fallback so a shared sheet is readable without JavaScript. */
function staticTable(doc: SheetDoc): string {
  const table = tableFromDoc(doc, undefined, { formulas: false }).slice(0, 200);
  if (!table.length) return '<p class="ws-sub">这个表格还是空的。</p>';
  const [head, ...body] = table;
  return `<div class="ws-page"><table class="record-table"><thead><tr>${head
    .map((h) => `<th>${escapeHtml(String(h ?? ''))}</th>`)
    .join('')}</tr></thead><tbody>${body
    .map((r) => `<tr>${r.map((v) => `<td>${escapeHtml(v === null || v === undefined ? '' : typeof v === 'object' && 'e' in (v as { e: string }) ? (v as { e: string }).e : String(v))}</td>`).join('')}</tr>`)
    .join('')}</tbody></table><p class="ws-note">这是表格内容的静态视图，开启 JavaScript 可以编辑与实时同步。</p></div>`;
}

sheetsRoutes.get('/sheets/:id/history', (c) => {
  const id = c.req.param('id');
  const hit = resolve(c, id);
  if (!hit) return c.redirect('/sheets');
  if (!hit.canEdit) {
    if (hit.userId === null) return c.redirect(loginUrl(`${sheetPath(id)}/history`));
    return c.html(sheetsLayout('无法访问', '<div class="ws-page"><h1>只有作者能查看版本历史</h1><p class="ws-sub"><a href="/sheets">回到表格列表</a></p></div>', { active: 'sheets', authed: true }), 403);
  }
  const revs = listRevisions(id, 200);
  return c.html(
    sheetsLayout(
      `${hit.row.title} · 版本`,
      `<div class="ws-page">
  <div class="ws-head"><div><h1>${escapeHtml(hit.row.title)}</h1><p class="ws-sub">共 ${revs.length} 个版本。<a href="${sheetPath(id)}">回到表格</a> · 编辑页里的「版本」面板可以直接对比与回滚。</p></div></div>
  <table class="record-table"><thead><tr><th>版本</th><th>类型</th><th>说明</th><th>单元格</th><th>快照大小</th><th>时间</th><th>操作</th></tr></thead><tbody>
  ${revs
    .map(
      (r) =>
        `<tr><td class="num">v${r.rev}</td><td>${sourceLabel(r.source)}</td><td>${escapeHtml(r.label || '—')}</td>
         <td class="num">${r.cells}</td><td class="num">${(r.bytes / 1024).toFixed(1)} KB</td>
         <td class="muted">${escapeHtml(r.created_at)}${r.author ? ` · ${escapeHtml(r.author)}` : ''}</td>
         <td class="docacts"><a class="btn btn-quiet" href="${sheetPath(id)}/compare/${r.rev}">与当前对比</a></td></tr>`,
    )
    .join('')}
  </tbody></table>
</div>`,
      { active: 'sheets', authed: true },
    ),
  );
});

sheetsRoutes.get('/sheets/:id/compare/:rev', (c) => {
  const id = c.req.param('id');
  const rev = Number(c.req.param('rev'));
  const hit = resolve(c, id);
  if (!hit?.canEdit) return c.redirect('/sheets');
  const before = revisionDoc(id, rev);
  const now = readDoc(id);
  if (!before || !now || !Number.isFinite(rev)) return c.text('版本不存在', 404);
  const diff = diffDocs(before, now);
  return c.html(
    sheetsLayout(
      `版本对比 v${rev}`,
      `<div class="ws-page">
  <div class="ws-head"><div><h1>v${rev} → 当前</h1><p class="ws-sub">新增 ${diff.counts.add} · 修改 ${diff.counts.chg} · 删除 ${diff.counts.del}${diff.truncated ? '（已截断）' : ''}</p></div></div>
  ${diff.structural.length ? `<ul class="struct">${diff.structural.map((s) => `<li>${escapeHtml(s)}</li>`).join('')}</ul>` : ''}
  <table class="record-table"><thead><tr><th>位置</th><th>v${rev}</th><th>当前</th><th>类型</th></tr></thead><tbody>
  ${diff.cells
    .map(
      (d) =>
        `<tr class="d-${d.kind}"><td>${escapeHtml(d.tab)}!${escapeHtml(d.a1)}</td><td>${escapeHtml(d.before)}</td><td>${escapeHtml(d.after)}</td><td>${d.kind === 'add' ? '新增' : d.kind === 'del' ? '删除' : '修改'}</td></tr>`,
    )
    .join('')}
  </tbody></table>
</div>`,
      { active: 'sheets', authed: true },
    ),
  );
});

function sourceLabel(source: string): string {
  return source === 'manual' ? '手动' : source === 'restore' ? '回滚' : source === 'import' ? '导入' : '自动';
}

// --- JSON API --------------------------------------------------------------

const MAX_OPS = 2000;

function denied(c: Context<AppEnv>, id: string, hit: Access | null, status: 403 | 404) {
  if (!hit) return c.json({ ok: false, error: 'not found' }, 404);
  if (hit.userId === null) return c.json({ ok: false, error: 'login required', login: loginUrl(sheetPath(id)) }, 401);
  return c.json({ ok: false, error: status === 403 ? '没有编辑权限' : '无法访问' }, status);
}

sheetsRoutes.get('/sheets/api/session', (c) => c.json({ ok: true, userId: sessionUser(c) }));

sheetsRoutes.post('/sheets/api/sheets', async (c) => {
  const userId = sessionUser(c);
  if (userId === null) return c.json({ ok: false, error: 'login required' }, 401);
  const body = await c.req.json().catch(() => ({}) as Record<string, unknown>);
  const title = String(body.title ?? '').trim().slice(0, 120) || '未命名表格';
  const tpl = typeof body.template === 'string' ? buildTemplate(body.template) : null;
  const visibility: Visibility = body.visibility === 'public' ? 'public' : 'private';
  const id = createSheet(title, userId, tpl ?? undefined, visibility);
  const doc = readDoc(id) ?? normalizeDoc(null);
  return c.json({ ok: true, id, rev: getSheet(id)?.rev ?? 1, doc, visibility });
});

sheetsRoutes.get('/sheets/api/sheets/:id', (c) => {
  const id = c.req.param('id');
  const hit = resolve(c, id);
  if (!hit?.canView) return denied(c, id, hit, 403);
  return c.json({
    ok: true,
    id,
    title: hit.row.title,
    rev: hit.row.rev,
    visibility: hit.row.visibility,
    canEdit: hit.canEdit,
    me: hit.userId,
    doc: readDoc(id) ?? normalizeDoc(null),
  });
});

sheetsRoutes.post('/sheets/api/sheets/:id/ops', async (c) => {
  const id = c.req.param('id');
  const hit = resolve(c, id);
  if (!hit?.canEdit) return denied(c, id, hit, 403);
  const body = await c.req.json().catch(() => null as unknown);
  if (!body || typeof body !== 'object') return c.json({ ok: false, error: 'bad body' }, 400);
  const raw = (body as { ops?: unknown }).ops;
  if (!Array.isArray(raw)) return c.json({ ok: false, error: 'ops required' }, 400);
  if (raw.length > MAX_OPS) return c.json({ ok: false, error: `一次最多 ${MAX_OPS} 个操作` }, 413);
  const ops = raw.map(sanitizeOp).filter(Boolean) as Op[];
  if (!ops.length) return c.json({ ok: true, rev: hit.row.rev, values: [] });
  const out = applyToSheet(id, ops, actor(hit.userId, body), {
    baseRev: Number((body as { rev?: unknown }).rev) || undefined,
    source: (body as { source?: string }).source === 'manual' ? 'manual' : 'auto',
    label: String((body as { label?: unknown }).label ?? '').slice(0, 120),
  });
  return c.json(out, out.ok ? 200 : 409);
});

sheetsRoutes.post('/sheets/api/sheets/:id/snapshot', async (c) => {
  const id = c.req.param('id');
  const hit = resolve(c, id);
  if (!hit?.canEdit) return denied(c, id, hit, 403);
  const body = await c.req.json().catch(() => ({}) as Record<string, unknown>);
  const out = snapshotSheet(id, actor(hit.userId, body), String(body.label ?? ''));
  return c.json(out, out.ok ? 200 : 404);
});

sheetsRoutes.post('/sheets/api/sheets/:id/restore', async (c) => {
  const id = c.req.param('id');
  const hit = resolve(c, id);
  if (!hit?.canEdit) return denied(c, id, hit, 403);
  const body = await c.req.json().catch(() => ({}) as Record<string, unknown>);
  const rev = Number(body.rev);
  if (!Number.isInteger(rev)) return c.json({ ok: false, error: 'rev required' }, 400);
  const out = restoreSheet(id, rev, actor(hit.userId, body));
  return c.json(out, out.ok ? 200 : 404);
});

sheetsRoutes.get('/sheets/api/sheets/:id/revisions', (c) => {
  const id = c.req.param('id');
  const hit = resolve(c, id);
  if (!hit?.canEdit) return denied(c, id, hit, 403);
  return c.json({ ok: true, revisions: listRevisions(id, Number(c.req.query('limit') ?? 200)) });
});

sheetsRoutes.get('/sheets/api/sheets/:id/revisions/:rev', (c) => {
  const id = c.req.param('id');
  const hit = resolve(c, id);
  if (!hit?.canEdit) return denied(c, id, hit, 403);
  const doc = revisionDoc(id, Number(c.req.param('rev')));
  if (!doc) return c.json({ ok: false, error: 'not found' }, 404);
  return c.json({ ok: true, doc });
});

sheetsRoutes.get('/sheets/api/sheets/:id/diff', (c) => {
  const id = c.req.param('id');
  const hit = resolve(c, id);
  if (!hit?.canEdit) return denied(c, id, hit, 403);
  const from = Number(c.req.query('from'));
  const to = Number(c.req.query('to'));
  const a = Number.isFinite(to) && to > 0 ? revisionDoc(id, to) : readDoc(id);
  const b = revisionDoc(id, from);
  if (!a || !b) return c.json({ ok: false, error: 'not found' }, 404);
  return c.json({ ok: true, diff: diffDocs(b, a) });
});

sheetsRoutes.post('/sheets/api/sheets/:id/rename', async (c) => {
  const id = c.req.param('id');
  const hit = resolve(c, id);
  if (!hit?.canEdit) return denied(c, id, hit, 403);
  const body = await c.req.json().catch(() => ({}) as Record<string, unknown>);
  const title = String(body.title ?? '').trim().slice(0, 120);
  if (!title) return c.json({ ok: false, error: '名称不能为空' }, 400);
  renameSheet(id, title);
  broadcast(id, { t: 'snapshot', rev: getSheet(id)?.rev ?? 0, reason: 'rename' });
  return c.json({ ok: true, title });
});

sheetsRoutes.post('/sheets/api/sheets/:id/visibility', async (c) => {
  const id = c.req.param('id');
  const hit = resolve(c, id);
  if (!hit?.canEdit) return denied(c, id, hit, 403);
  const body = await c.req.json().catch(() => ({}) as Record<string, unknown>);
  const visibility: Visibility = body.visibility === 'public' ? 'public' : 'private';
  setSheetVisibility(id, visibility);
  broadcast(id, { t: 'visibility', visibility });
  return c.json({ ok: true, visibility, url: visibility === 'public' ? sheetPath(id) : undefined });
});

sheetsRoutes.post('/sheets/api/sheets/:id/trash', (c) => {
  const id = c.req.param('id');
  const hit = resolve(c, id);
  if (!hit?.canEdit) return denied(c, id, hit, 403);
  trashSheet(id);
  broadcast(id, { t: 'deleted' });
  return c.json({ ok: true });
});

sheetsRoutes.post('/sheets/api/sheets/:id/cursor', async (c) => {
  const id = c.req.param('id');
  const hit = resolve(c, id);
  if (!hit?.canView) return denied(c, id, hit, 403);
  const body = await c.req.json().catch(() => ({}) as Record<string, unknown>);
  const clientId = String(body.clientId ?? '');
  if (!clientId) return c.json({ ok: false }, 400);
  setSelection(
    id,
    clientId,
    body.selection
      ? (() => {
          const sel = body.selection as Member['selection'];
          return { tab: String(sel?.tab ?? ''), a1: String(sel?.a1 ?? ''), to: sel?.to ? String(sel.to) : undefined };
        })()
      : undefined,
  );
  return c.json({ ok: true });
});

sheetsRoutes.get('/sheets/api/sheets/:id/events', (c) => {
  const id = c.req.param('id');
  const hit = resolve(c, id);
  if (!hit?.canView) return denied(c, id, hit, 403);
  const clientId = c.req.query('clientId') ?? crypto.randomUUID();
  const name = c.req.query('name') ?? (hit.userId !== null ? `用户 ${hit.userId}` : '访客');

  return streamSSE(c, async (stream) => {
    let closed = false;
    const send = (ev: ServerEvent) => {
      if (closed) return;
      stream.writeSSE({ event: ev.t, data: JSON.stringify(ev) }).catch(() => {
        closed = true;
      });
    };
    const off = subscribe(id, clientId, name, send, hit.row.rev);
    const beat = setInterval(() => {
      if (closed) return;
      heartbeat(id, clientId);
      stream.writeSSE({ event: 'ping', data: String(Date.now()) }).catch(() => {
        closed = true;
      });
    }, 25_000);
    await new Promise<void>((resolve) => {
      stream.onAbort(() => {
        closed = true;
        clearInterval(beat);
        off();
        resolve();
      });
    });
  });
});

sheetsRoutes.get('/sheets/api/sheets/:id/export.csv', (c) => {
  const id = c.req.param('id');
  const hit = resolve(c, id);
  if (!hit?.canView) return denied(c, id, hit, 403);
  const doc = readDoc(id);
  if (!doc) return c.text('not found', 404);
  const rows = tableToDelimited(
    tableFromDoc(doc, c.req.query('tab'), { formulas: c.req.query('formulas') === '1' }),
    c.req.query('sep') === 'tab' ? '\t' : ',',
  );
  const name = (hit.row.title ?? 'sheet').replace(/[/\\?%*:|"<>]/g, '-');
  return new Response('﻿' + rows, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${encodeURIComponent(name)}.csv"`,
    },
  });
});

sheetsRoutes.post('/sheets/import', async (c) => {
  const userId = sessionUser(c);
  if (userId === null) return c.redirect(loginUrl('/sheets'));
  const formData = await c.req.formData().catch(() => null);
  const file = formData?.get('file');
  if (!file || typeof file === 'string') return c.redirect('/sheets');
  const text = await file.text();
  const title = String(formData?.get('title') ?? '').trim() || file.name.replace(/\.[^.]+$/, '');
  const table = parseDelimited(text);
  const doc = docFromTable(table.rows, 'Sheet1');
  const id = createSheet(title || '导入表格', userId, doc);
  return c.redirect(sheetPath(id));
});

/** Absent means untouched; explicit null clears. JSON drops undefined, so check presence. */
function content(o: Record<string, unknown>, value: (v: unknown) => string | number | boolean | null) {
  const out: { f?: string | null; v?: string | number | boolean | null } = {};
  if ('f' in o) out.f = o.f === null || o.f === undefined ? null : String(value(o.f) ?? '');
  if ('v' in o) out.v = value(o.v);
  return out;
}

function actor(
  userId: number | null,
  body: unknown,
): { authorId: number; clientId: string; name: string } {
  const b = (body ?? {}) as { clientId?: unknown; name?: unknown };
  return {
    authorId: userId ?? 0,
    clientId: String(b.clientId ?? 'server'),
    name: String(b.name ?? (userId !== null ? `用户 ${userId}` : '访客')),
  };
}

// Wire payloads become ops only after this pass: unknown kinds drop, and every
// string/number is clamped before it can reach the doc or the database.
function sanitizeOp(raw: unknown): Op | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const tab = String(o.tab ?? '').slice(0, 60);
  const a1 = String(o.a1 ?? '').slice(0, 12);
  const from = String(o.from ?? '').slice(0, 12);
  const to = String(o.to ?? '').slice(0, 12);
  const num = (v: unknown, d = 0, max = 200000): number => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(0, Math.min(max, Math.trunc(n))) : d;
  };
  const style = (v: unknown) => {
    if (v === null || v === undefined) return v as null;
    if (typeof v !== 'object') return undefined;
    const s = v as Record<string, unknown>;
    const out: Record<string, string | number> = {};
    for (const k of ['b', 'i', 'u', 'wrap', 'bd'] as const) if (s[k] === 1 || s[k] === 0) out[k] = Number(s[k]);
    for (const k of ['fg', 'bg', 'fmt'] as const) if (typeof s[k] === 'string') out[k] = (s[k] as string).slice(0, 40);
    for (const k of ['ha', 'va'] as const) if (typeof s[k] === 'string') out[k] = (s[k] as string).slice(0, 1);
    return out;
  };
  const value = (v: unknown) => {
    if (v === null || v === undefined) return null;
    if (typeof v === 'boolean') return v;
    if (typeof v === 'number') return Number.isFinite(v) ? v : null;
    if (typeof v === 'string') return v.slice(0, 20000);
    return null;
  };

  switch (o.k) {
    case 'set':
      return { k: 'set', tab, a1, ...content(o, value), s: 's' in o ? (style(o.s) as never) : undefined };
    case 'fill':
      return { k: 'fill', tab, from, to, ...content(o, value), s: 's' in o ? (style(o.s) as never) : undefined };
    case 'clear':
      return { k: 'clear', tab, from, to: to || undefined, what: o.what === 'content' || o.what === 'format' ? o.what : 'all' };
    case 'style':
      return { k: 'style', tab, from, to: to || undefined, s: (style(o.s) ?? {}) as never };
    case 'paste': {
      const rows = Array.isArray(o.rows) ? o.rows.slice(0, 2000) : [];
      return {
        k: 'paste',
        tab,
        to: to || a1,
        rows: rows.slice(0, 5000).map((r: unknown) => (Array.isArray(r) ? r.slice(0, 500).map(value) : [value(r)])),
      };
    }
    case 'row-ins':
    case 'row-del':
      return { k: o.k, tab, at: num(o.at), count: Math.max(1, num(o.count, 1, 5000)) } as Op;
    case 'col-ins':
    case 'col-del':
      return { k: o.k, tab, at: num(o.at), count: Math.max(1, num(o.count, 1, 500)) } as Op;
    case 'dim':
      return { k: 'dim', tab, axis: o.axis === 'h' ? 'h' : 'w', at: num(o.at), size: num(o.size, 100, 600) };
    case 'freeze':
      return { k: 'freeze', tab, r: num(o.r, 0, 5000), c: num(o.c, 0, 512) };
    case 'merge':
      return { k: 'merge', tab, from, to };
    case 'unmerge':
      return { k: 'unmerge', tab, from };
    case 'tab-add':
      return { k: 'tab-add', name: String(o.name ?? '').slice(0, 40) || 'Sheet' };
    case 'tab-rename':
      return { k: 'tab-rename', tab, name: String(o.name ?? '').slice(0, 40) || 'Sheet' };
    case 'tab-del':
      return { k: 'tab-del', tab };
    case 'tab-move':
      return { k: 'tab-move', tab, to: num(o.to) };
    case 'grow':
      return { k: 'grow', tab, rows: num(o.rows, 0, 100000) || undefined, cols: num(o.cols, 0, 512) || undefined };
    case 'active':
      return { k: 'active', tab };
    default:
      return null;
  }
}


// --- static assets (public, cacheable) ------------------------------------

const JS_ASSET_RE = /^\/js\/([A-Za-z0-9._/-]+\.js)$/;

sheetsRoutes.get('/js/*', (c) => {
  const match = JS_ASSET_RE.exec(new URL(c.req.url).pathname);
  if (!match) return c.text('Not Found', 404);
  const rel = match[1];
  if (rel.includes('..')) return c.text('Not Found', 404);
  const file = path.join(process.cwd(), 'public', 'js', rel);
  try {
    return c.body(readFileSync(file), 200, {
      'Content-Type': 'text/javascript; charset=utf-8',
      'Cache-Control': 'no-cache',
    });
  } catch {
    return c.text('Not Found', 404);
  }
});
