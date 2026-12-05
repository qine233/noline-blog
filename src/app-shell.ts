import type { ChromeOptions } from './render.js';
import { chrome } from './render.js';

export type SheetsNavOptions = ChromeOptions;

/**
 * The spreadsheet surface. It reuses the site chrome so the grid, the blog and
 * the back-office read as one product; only sheets.css is added on top.
 */
export function sheetsLayout(title: string, bodyHtml: string, opts: SheetsNavOptions = {}): string {
  return chrome(title, bodyHtml, {
    ...opts,
    active: opts.active ?? 'sheets',
    stylesheets: ['/sheets.css'],
  });
}
