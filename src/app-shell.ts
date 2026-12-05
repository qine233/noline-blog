import { escapeHtml } from './lib/escape.js';
import { getSetting } from './db.js';

export interface SheetsNavOptions {
  active?: 'sheets' | 'blog' | 'admin';
  /** The sheet editor owns the viewport, so it skips the page container. */
  full?: boolean;
  /** Extra <head> markup, used for the module's own stylesheet/scripts. */
  head?: string;
  bodyClass?: string;
  authed?: boolean;
}

export function workspaceName(): string {
  return getSetting('workspace_title') || '工作表格';
}

// The front-end chrome for the spreadsheet surface. It sits beside the blog in
// the site nav, so the grid is a product page rather than a back-office screen.
export function sheetsLayout(
  title: string,
  bodyHtml: string,
  opts: SheetsNavOptions = {},
): string {
  const links: ['sheets' | 'blog' | 'admin', string, string][] = [
    ['blog', '/', '首页'],
    ['sheets', '/sheets', '表格'],
  ];
  if (opts.authed) links.push(['admin', '/admin', '内容后台']);
  const nav = links
    .map(
      ([id, href, label]) =>
        `<a href="${href}"${opts.active === id ? ' class="on" aria-current="page"' : ''}>${label}</a>`,
    )
    .join('');
  const account = opts.authed
    ? '<form method="post" action="/admin/logout" class="barform"><button type="submit" class="btn btn-quiet">退出</button></form>'
    : `<a class="btn btn-quiet" href="/admin/login?next=${encodeURIComponent('/sheets')}">登录</a>`;

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<title>${escapeHtml(title)} · ${escapeHtml(workspaceName())}</title>
<link rel="stylesheet" href="/sheets.css">
${opts.head ?? ''}
</head>
<body class="${opts.bodyClass ?? ''}">
${opts.full ? '' : '<a class="skip" href="#ws-content">跳到主要内容</a>'}
<header class="ws-bar">
  <a class="ws-brand" href="/sheets"><span class="ws-mark" aria-hidden="true"></span>${escapeHtml(workspaceName())}</a>
  <nav class="ws-nav" aria-label="站点导航">${nav}</nav>
  <div class="ws-space"></div>
  <div class="ws-slot" id="ws-slot"></div>
  <div class="ws-account">${account}</div>
</header>
${opts.full ? bodyHtml : `<main class="ws-wrap" id="ws-content">${bodyHtml}</main>`}
</body>
</html>`;
}
