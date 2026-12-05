import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import type { MiddlewareHandler } from 'hono';
import { streamSSE } from 'hono/streaming';
import { getCookie } from 'hono/cookie';
import type { AppEnv } from '../types.js';
import { SESSION_COOKIE, verifySession } from '../auth.js';
import { escapeHtml } from '../lib/escape.js';
import { appLayout } from '../app-shell.js';
import { getUserById, userCount } from '../db.js';
import {
  createSheet,
  getSheet,
  listRevisions,
  listSheets,
  readDoc,
  renameSheet,
  revisionDoc,
  sheetStats,
  trashSheet,
} from '../sheets/store.js';
import { applyToSheet, restoreSheet, snapshotSheet } from '../sheets/service.js';
import { diffDocs } from '../sheets/diff.js';
import { buildTemplate, TEMPLATES } from '../sheets/templates.js';
import { docFromTable, parseDelimited, tableFromDoc, tableToDelimited } from '../sheets/csv.js';
import { normalizeDoc, type Op, type SheetDoc } from '../sheets/doc.js';
import { broadcast, heartbeat, liveCount, setSelection, subscribe, type Member, type ServerEvent } from '../sheets/live.js';

export const appRoutes = new Hono<AppEnv>();

const requireUser: MiddlewareHandler<AppEnv> = async (c, next) => {
  const token = getCookie(c, SESSION_COOKIE);
  const userId = token ? verifySession(token) : null;
  if (!userId) {
    return c.redirect('/admin/login?next=' + encodeURIComponent(new URL(c.req.url).pathname));
  }
  c.set('userId', userId);
  await next();
};

appRoutes.use('/app', requireUser);
appRoutes.use('/app/*', async (c, next) => {
  // Module scripts carry no data, so they stay cacheable without a session.
  if (new URL(c.req.url).pathname.startsWith('/app/js/')) return next();
  return requireUser(c, next);
});

appRoutes.get('/app', async (c) => {
  if (userCount() === 0) return c.redirect('/admin/setup');
  const userId = c.get('userId');
  const sheets = listSheets(userId).slice(0, 6);
  const stats = sheetStats();
  const cards = TEMPLATES.map(
    (t) =>
      `<button class="tpl" data-tpl="${escapeHtml(t.id)}"><strong>${escapeHtml(t.name)}</strong><span>${escapeHtml(t.hint)}</span></button>`,
  ).join('');
  const rows = sheets.length
    ? sheets
        .map(
          (s) =>
            `<tr><td><a href="/app/sheets/${encodeURIComponent(s.id)}">${escapeHtml(s.title)}</a></td>
             <td class="num">v${s.rev}</td>
             <td class="num">${s.cells}</td>
             <td class="num">${s.tabs.length}</td>
             <td class="muted">${escapeHtml(s.updated_at)}</td></tr>`,
        )
        .join('')
    : `<tr><td colspan="5" class="muted">还没有表格，用上面的模板建一个。</td></tr>`;

  return c.html(
    appLayout(
      '工作台',
      `<h1>工作台</h1>
<p class="lede">手写内核的在线表格：公式、版本、多人实时同步。已存 ${stats.sheets} 个表格、${stats.revisions} 个版本（${(stats.bytes / 1024).toFixed(1)} KB 快照）。</p>
<div class="tpl-row">${cards}
<button class="tpl blank" id="blank-tpl"><strong>空白表格</strong><span>从零开始，200 行 × 26 列</span></button>
</div>
<h2>最近表格</h2>
<table class="grid-table"><thead><tr><th>名称</th><th>版本</th><th>单元格</th><th>标签页</th><th>更新时间</th></tr></thead><tbody>${rows}</tbody></table>
<script type="module" src="/app/js/web/home.js"></script>`,
      { active: 'home' },
    ),
  );
});

appRoutes.get('/app/sheets', (c) => {
  const userId = c.get('userId');
  const q = c.req.query('q') ?? '';
  const sheets = listSheets(userId, q || undefined);
  return c.html(
    appLayout(
      '我的表格',
      `<h1>我的表格</h1>
<form method="get" class="row-form"><input name="q" placeholder="搜索表格名称" value="${escapeHtml(q)}"><button>搜索</button></form>
<table class="grid-table"><thead><tr><th>名称</th><th>版本</th><th>单元格</th><th>在线</th><th>更新时间</th><th></th></tr></thead><tbody>
${
  sheets.length
    ? sheets
        .map(
          (s) =>
            `<tr><td><a href="/app/sheets/${encodeURIComponent(s.id)}">${escapeHtml(s.title)}</a><div class="tabs-line">${s.tabs
              .map((t) => `<span>${escapeHtml(t.name)} ${t.cells}</span>`)
              .join('')}</div></td>
             <td class="num">v${s.rev}</td><td class="num">${s.cells}</td>
             <td class="num" data-live="${encodeURIComponent(s.id)}">${liveCount(s.id) || ''}</td>
             <td class="muted">${escapeHtml(s.updated_at)}</td>
             <td class="actions"><a class="btn-ghost" href="/app/sheets/${encodeURIComponent(s.id)}/history">版本</a>
             <a class="btn-ghost" href="/app/api/sheets/${encodeURIComponent(s.id)}/export.csv">导出 CSV</a></td></tr>`,
        )
        .join('')
    : '<tr><td colspan="6" class="muted">没有匹配的表格。</td></tr>'
}
</tbody></table>
<h2>导入 CSV</h2>
<form method="post" action="/app/sheets/import" enctype="multipart/form-data" class="row-form">
  <input type="file" name="file" accept=".csv,.tsv,.txt" required>
  <input name="title" placeholder="表格名称（留空用文件名）">
  <button type="submit">导入</button>
</form>`,
      { active: 'sheets' },
    ),
  );
});

appRoutes.get('/app/sheets/:id', async (c) => {
  const id = c.req.param('id');
  const row = getSheet(id);
  if (!row) return c.redirect('/app/sheets');
  const doc = readDoc(id) ?? normalizeDoc(null);
  const me = c.get('userId');
  const boot = {
    id,
    title: row.title,
    rev: row.rev,
    doc,
    me: { userId: me, name: getUserById(me)?.username ?? `用户 ${me}`, clientId: crypto.randomUUID() },
    templates: TEMPLATES.map((t) => t.id),
    hasVersions: listRevisions(id, 1).length > 0,
    owner: row.owner_id === me,
  };
  return c.html(
    appLayout(
      row.title,
      `<div id="sheet-app" class="sheet-shell" data-sheet="${escapeHtml(id)}"></div>
<script id="sheet-boot" type="application/json">${JSON.stringify(boot).replace(/</g, '\\u003c')}</script>
<script type="module" src="/app/js/web/sheet.js"></script>`,
      { active: 'sheets', full: true, bodyClass: 'wb-sheet' },
    ),
  );
});

appRoutes.get('/app/sheets/:id/history', (c) => {
  const id = c.req.param('id');
  const row = getSheet(id);
  if (!row) return c.redirect('/app/sheets');
  const revs = listRevisions(id, 200);
  return c.html(
    appLayout(
      `${row.title} · 版本`,
      `<h1>${escapeHtml(row.title)}</h1>
<p class="lede">共 ${revs.length} 个版本。表格编辑页里的「版本」面板可以直接对比与回滚。</p>
<table class="grid-table"><thead><tr><th>版本</th><th>类型</th><th>说明</th><th>单元格</th><th>快照大小</th><th>时间</th><th>操作</th></tr></thead><tbody>
${revs
  .map(
    (r) =>
      `<tr><td class="num">v${r.rev}</td><td>${sourceLabel(r.source)}</td><td>${escapeHtml(r.label || '—')}</td>
       <td class="num">${r.cells}</td><td class="num">${(r.bytes / 1024).toFixed(1)} KB</td>
       <td class="muted">${escapeHtml(r.created_at)}${r.author ? ` · ${escapeHtml(r.author)}` : ''}</td>
       <td class="actions"><a class="btn-ghost" href="/app/sheets/${encodeURIComponent(id)}/compare/${r.rev}">与当前对比</a></td></tr>`,
  )
  .join('')}
</tbody></table>`,
      { active: 'sheets' },
    ),
  );
});

appRoutes.get('/app/sheets/:id/compare/:rev', (c) => {
  const id = c.req.param('id');
  const rev = Number(c.req.param('rev'));
  const before = revisionDoc(id, rev);
  const now = readDoc(id);
  if (!before || !now || !Number.isFinite(rev)) return c.text('版本不存在', 404);
  const diff = diffDocs(before, now);
  return c.html(
    appLayout(
      `版本对比 v${rev}`,
      `<h1>v${rev} → 当前</h1>
<p class="lede">新增 ${diff.counts.add} · 修改 ${diff.counts.chg} · 删除 ${diff.counts.del}${diff.truncated ? '（已截断）' : ''}</p>
${diff.structural.length ? `<ul class="struct">${diff.structural.map((s) => `<li>${escapeHtml(s)}</li>`).join('')}</ul>` : ''}
<table class="grid-table diff"><thead><tr><th>位置</th><th>v${rev}</th><th>当前</th><th>类型</th></tr></thead><tbody>
${diff.cells
  .map(
    (d) =>
      `<tr class="d-${d.kind}"><td>${escapeHtml(d.tab)}!${escapeHtml(d.a1)}</td><td>${escapeHtml(d.before)}</td><td>${escapeHtml(d.after)}</td><td>${d.kind === 'add' ? '新增' : d.kind === 'del' ? '删除' : '修改'}</td></tr>`,
  )
  .join('')}
</tbody></table>`,
      { active: 'sheets' },
    ),
  );
});

function sourceLabel(source: string): string {
  return source === 'manual' ? '手动' : source === 'restore' ? '回滚' : source === 'import' ? '导入' : '自动';
}

// --- JSON API -------------------------------------------------------------

const MAX_OPS = 2000;

appRoutes.post('/app/api/sheets', async (c) => {
  const body = await c.req.json().catch(() => ({}) as Record<string, unknown>);
  const title = String(body.title ?? '').trim().slice(0, 120) || '未命名表格';
  const tpl = typeof body.template === 'string' ? buildTemplate(body.template) : null;
  const id = createSheet(title, c.get('userId'), tpl ?? undefined);
  const doc = readDoc(id) ?? normalizeDoc(null);
  return c.json({ ok: true, id, rev: getSheet(id)?.rev ?? 1, doc });
});

appRoutes.get('/app/api/sheets/:id', (c) => {
  const id = c.req.param('id');
  const row = getSheet(id);
  if (!row) return c.json({ ok: false, error: 'not found' }, 404);
  return c.json({ ok: true, id, title: row.title, rev: row.rev, doc: readDoc(id) ?? normalizeDoc(null) });
});

appRoutes.post('/app/api/sheets/:id/ops', async (c) => {
  const id = c.req.param('id');
  const body = await c.req.json().catch(() => null as unknown);
  if (!body || typeof body !== 'object') return c.json({ ok: false, error: 'bad body' }, 400);
  const raw = (body as { ops?: unknown }).ops;
  if (!Array.isArray(raw)) return c.json({ ok: false, error: 'ops required' }, 400);
  if (raw.length > MAX_OPS) return c.json({ ok: false, error: `一次最多 ${MAX_OPS} 个操作` }, 413);
  const ops = raw.map(sanitizeOp).filter(Boolean) as Op[];
  if (!ops.length) return c.json({ ok: true, rev: getSheet(id)?.rev ?? 0, values: [] });
  const out = applyToSheet(id, ops, actor(c, body), {
    baseRev: Number((body as { rev?: unknown }).rev) || undefined,
    source: (body as { source?: string }).source === 'manual' ? 'manual' : 'auto',
    label: String((body as { label?: unknown }).label ?? '').slice(0, 120),
  });
  return c.json(out, out.ok ? 200 : 409);
});

appRoutes.post('/app/api/sheets/:id/snapshot', async (c) => {
  const body = await c.req.json().catch(() => ({}) as Record<string, unknown>);
  const out = snapshotSheet(c.req.param('id'), actor(c, body), String(body.label ?? ''));
  return c.json(out, out.ok ? 200 : 404);
});

appRoutes.post('/app/api/sheets/:id/restore', async (c) => {
  const body = await c.req.json().catch(() => ({}) as Record<string, unknown>);
  const rev = Number(body.rev);
  if (!Number.isInteger(rev)) return c.json({ ok: false, error: 'rev required' }, 400);
  const out = restoreSheet(c.req.param('id'), rev, actor(c, body));
  return c.json(out, out.ok ? 200 : 404);
});

appRoutes.get('/app/api/sheets/:id/revisions', (c) => {
  const id = c.req.param('id');
  return c.json({ ok: true, revisions: listRevisions(id, Number(c.req.query('limit') ?? 200)) });
});

appRoutes.get('/app/api/sheets/:id/revisions/:rev', (c) => {
  const doc = revisionDoc(c.req.param('id'), Number(c.req.param('rev')));
  if (!doc) return c.json({ ok: false, error: 'not found' }, 404);
  return c.json({ ok: true, doc });
});

appRoutes.get('/app/api/sheets/:id/diff', (c) => {
  const id = c.req.param('id');
  const from = Number(c.req.query('from'));
  const to = Number(c.req.query('to'));
  const a = Number.isFinite(to) && to > 0 ? revisionDoc(id, to) : readDoc(id);
  const b = revisionDoc(id, from);
  if (!a || !b) return c.json({ ok: false, error: 'not found' }, 404);
  return c.json({ ok: true, diff: diffDocs(b, a) });
});

appRoutes.post('/app/api/sheets/:id/rename', async (c) => {
  const body = await c.req.json().catch(() => ({}) as Record<string, unknown>);
  const title = String(body.title ?? '').trim().slice(0, 120);
  if (!title) return c.json({ ok: false, error: '名称不能为空' }, 400);
  renameSheet(c.req.param('id'), title);
  broadcast(c.req.param('id'), { t: 'snapshot', rev: getSheet(c.req.param('id'))?.rev ?? 0, reason: 'rename' });
  return c.json({ ok: true, title });
});

appRoutes.post('/app/api/sheets/:id/trash', (c) => {
  const id = c.req.param('id');
  trashSheet(id);
  broadcast(id, { t: 'deleted' });
  return c.json({ ok: true });
});

appRoutes.post('/app/api/sheets/:id/cursor', async (c) => {
  const body = await c.req.json().catch(() => ({}) as Record<string, unknown>);
  const clientId = String(body.clientId ?? '');
  if (!clientId) return c.json({ ok: false }, 400);
  setSelection(
    c.req.param('id'),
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

appRoutes.get('/app/api/sheets/:id/events', (c) => {
  const id = c.req.param('id');
  const row = getSheet(id);
  if (!row) return c.json({ ok: false, error: 'not found' }, 404);
  const clientId = c.req.query('clientId') ?? crypto.randomUUID();
  const name = c.req.query('name') ?? `用户 ${c.get('userId')}`;

  return streamSSE(c, async (stream) => {
    let closed = false;
    const send = (ev: ServerEvent) => {
      if (closed) return;
      stream.writeSSE({ event: ev.t, data: JSON.stringify(ev) }).catch(() => {
        closed = true;
      });
    };
    const off = subscribe(id, clientId, name, send, row.rev);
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

appRoutes.get('/app/api/sheets/:id/export.csv', (c) => {
  const id = c.req.param('id');
  const doc = readDoc(id);
  if (!doc) return c.text('not found', 404);
  const rows = tableToDelimited(
    tableFromDoc(doc, c.req.query('tab'), { formulas: c.req.query('formulas') === '1' }),
    c.req.query('sep') === 'tab' ? '\t' : ',',
  );
  const name = (getSheet(id)?.title ?? 'sheet').replace(/[/\\?%*:|"<>]/g, '-');
  return new Response('﻿' + rows, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${encodeURIComponent(name)}.csv"`,
    },
  });
});

appRoutes.post('/app/sheets/import', async (c) => {
  const formData = await c.req.formData().catch(() => null);
  const file = formData?.get('file');
  if (!file || typeof file === 'string') return c.redirect('/app/sheets');
  const text = await file.text();
  const title = String(formData?.get('title') ?? '').trim() || file.name.replace(/\.[^.]+$/, '');
  const table = parseDelimited(text);
  const doc = docFromTable(table.rows, 'Sheet1');
  const id = createSheet(title || '导入表格', c.get('userId'), doc);
  return c.redirect(`/app/sheets/${encodeURIComponent(id)}`);
});

/** Absent means untouched; explicit null clears. JSON drops undefined, so check presence. */
function content(o: Record<string, unknown>, value: (v: unknown) => string | number | boolean | null) {
  const out: { f?: string | null; v?: string | number | boolean | null } = {};
  if ('f' in o) out.f = o.f === null || o.f === undefined ? null : String(value(o.f) ?? '');
  if ('v' in o) out.v = value(o.v);
  return out;
}

function actor(c: { get: (k: string) => number }, body: unknown): { authorId: number; clientId: string; name: string } {
  const b = (body ?? {}) as { clientId?: unknown; name?: unknown };
  return {
    authorId: c.get('userId'),
    clientId: String(b.clientId ?? 'server'),
    name: String(b.name ?? `用户 ${c.get('userId')}`),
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

// --- static assets for the workbench -------------------------------------

const APP_ASSET_RE = /^\/app\/js\/([A-Za-z0-9._/-]+\.js)$/;

appRoutes.get('/app/js/*', (c) => {
  const match = APP_ASSET_RE.exec(new URL(c.req.url).pathname);
  if (!match) return c.text('Not Found', 404);
  const rel = match[1];
  if (rel.includes('..')) return c.text('Not Found', 404);
  const file = path.join(process.cwd(), 'public', 'app', 'js', rel);
  try {
    return c.body(readFileSync(file), 200, { 'Content-Type': 'text/javascript; charset=utf-8' });
  } catch {
    return c.text('Not Found', 404);
  }
});
