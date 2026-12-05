import { escapeHtml } from './lib/escape.js';
import { getSetting } from './db.js';

export interface AppNavOptions {
  active?: 'home' | 'sheets' | 'blog' | 'admin';
  /** The sheet editor owns the viewport, so it skips the article container. */
  full?: boolean;
  /** Extra <head> markup, used for the module's own stylesheet/scripts. */
  head?: string;
  bodyClass?: string;
}

export function workspaceName(): string {
  return getSetting('workspace_title') || '工作台';
}

export function appLayout(title: string, bodyHtml: string, opts: AppNavOptions = {}): string {
  const links: [string, string, string][] = [
    ['home', '/app', '工作台'],
    ['sheets', '/app/sheets', '表格'],
    ['blog', '/', '博客'],
    ['admin', '/admin', '内容后台'],
  ];
  const nav = links
    .map(
      ([id, href, label]) =>
        `<a href="${href}"${opts.active === id ? ' class="on"' : ''}>${label}</a>`,
    )
    .join('');

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)} · ${escapeHtml(workspaceName())}</title>
<link rel="stylesheet" href="/app.css">
${opts.head ?? ''}
</head>
<body class="${opts.bodyClass ?? ''}">
<header class="wb-bar">
  <a class="wb-brand" href="/app">${escapeHtml(workspaceName())}</a>
  <nav class="wb-nav">${nav}</nav>
  <div class="wb-slot" id="wb-slot"></div>
</header>
${opts.full ? bodyHtml : `<main class="wb-main">${bodyHtml}</main>`}
</body>
</html>`;
}
