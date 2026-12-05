import { escapeHtml } from './lib/escape.js';
import { runHook } from './plugins/loader.js';
import { getSetting } from './db.js';
import { getActiveTheme, getThemeConfig } from './theme/store.js';

export interface ChromeOptions {
  /** Which top-level section this page belongs to. */
  active?: 'home' | 'sheets' | 'admin';
  authed?: boolean;
  /** The sheet editor owns the viewport: no page container, no footer. */
  full?: boolean;
  /** Extra <head> markup. */
  head?: string;
  /** Surface stylesheet loaded after ui.css. */
  stylesheets?: string[];
  bodyClass?: string;
}

function hexToRgb(hex: string): string {
  const m = /^#?([0-9a-f]{6})$/i.exec((hex || '').trim());
  if (!m) return '66, 90, 239';
  const n = parseInt(m[1], 16);
  return `${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}`;
}

/**
 * Site identity comes from the active theme's settings, so the workbench and
 * the back-office wear the same face as the blog the reader already knows.
 */
function brand(): { title: string; avatar: string; accent: string; github: string; footer: string } {
  const config = getThemeConfig(getActiveTheme());
  return {
    title: config.site_title || getSetting('workspace_title') || '我的博客',
    avatar: config.avatar_url || '',
    accent: config.accent || '#425aef',
    github: config.github_url || '',
    footer: config.footer_text || '手写引擎驱动',
  };
}

// Runs before paint so a dark choice never flashes white.
const BOOTSTRAP = `(function(){var el=document.documentElement;var t=null;
try{t=localStorage.getItem('noline-theme');}catch(e){}
if(t!=='dark'&&t!=='light'){t=window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light';}
el.setAttribute('data-theme',t);})();`;

export function chrome(title: string, bodyHtml: string, opts: ChromeOptions = {}): string {
  const site = brand();
  const links: ['home' | 'sheets' | 'admin', string, string][] = [
    ['home', '/', '首页'],
    ['sheets', '/sheets', '表格'],
    ['admin', opts.authed ? '/admin' : '/admin/login', opts.authed ? '后台' : '登录'],
  ];
  const nav = links
    .map(
      ([id, href, label]) =>
        `<a class="nav-item${opts.active === id ? ' active' : ''}" href="${href}"${opts.active === id ? ' aria-current="page"' : ''}>${label}</a>`,
    )
    .join('');

  const actions = [
    site.github
      ? `<a class="icon-btn" href="${escapeHtml(site.github)}" target="_blank" rel="noopener" title="GitHub">GitHub</a>`
      : '',
    '<button type="button" class="icon-btn js-theme-toggle" title="切换深浅色" aria-label="切换深浅色">◐</button>',
    opts.authed
      ? '<form method="post" action="/admin/logout" class="inline"><button type="submit" class="icon-btn">退出</button></form>'
      : '',
  ].join('');

  const css = (opts.stylesheets ?? [])
    .map((href) => `<link rel="stylesheet" href="${href}">`)
    .join('\n');

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${escapeHtml(title)} · ${escapeHtml(site.title)}</title>
<script>${BOOTSTRAP}</script>
<link rel="stylesheet" href="/ui.css">
${css}
<style>:root{--accent-user:${escapeHtml(site.accent)};--accent-user-rgb:${hexToRgb(site.accent)};}</style>
${opts.head ?? ''}
</head>
<body class="${opts.bodyClass ?? ''}">
<div id="noline-progress" aria-hidden="true"></div>
<header class="topbar">
  <div class="topbar-inner">
    <a class="topbar-brand" href="/">
      ${site.avatar ? `<img class="topbar-logo" src="${escapeHtml(site.avatar)}" alt="" width="32" height="32">` : ''}
      <span class="topbar-name">${escapeHtml(site.title)}</span>
    </a>
    <nav class="topnav" aria-label="站点导航">${nav}</nav>
    <form class="topbar-search" method="get" action="/" role="search">
      <input type="search" name="s" placeholder="搜索文章…" autocomplete="off" aria-label="搜索文章">
      <kbd class="search-kbd">/</kbd>
    </form>
    <div class="topbar-actions">${actions}</div>
  </div>
</header>
${opts.full ? bodyHtml : `<main class="container">${bodyHtml}</main>
<footer class="site-footer"><div class="site-footer-note">
<p>© ${new Date().getFullYear()} ${escapeHtml(site.title)}</p>
<p>${escapeHtml(site.footer)} · <a href="/feed.xml">RSS</a></p>
</div></footer>`}
<script src="/ui.js" defer></script>
</body>
</html>`;

  return injectPluginHtml(html, opts.active ?? 'sheets', {
    site: { title: site.title },
    authed: opts.authed ?? false,
  });
}

// Plugin `head` / `body` hooks also apply to the app surfaces.
function injectPluginHtml(
  html: string,
  type: string,
  data: Record<string, unknown>,
): string {
  const base = { type, site: data.site, post: undefined, authed: data.authed, escape: escapeHtml };
  const head = runHook('head', base);
  const body = runHook('body', base);
  if (head) html = html.replace('</head>', `${head}\n</head>`);
  if (body) html = html.replace('</body>', `${body}\n</body>`);
  return html;
}

/** Back-office and message pages. */
export function layout(
  title: string,
  bodyHtml: string,
  opts?: { authed?: boolean },
): string {
  return chrome(title, bodyHtml, {
    active: 'admin',
    authed: opts?.authed,
    stylesheets: ['/style.css'],
  });
}
