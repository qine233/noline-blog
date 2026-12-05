import { formatValue } from './format.js';
import type { SheetDoc, SheetTab } from './doc.js';
import { key, parseKey } from './a1.js';
import { isError, type Value } from './formula/types.js';

/** A cell as it leaves the sheet: computed errors are written as their code. */
export type CsvCell = string | number | boolean | null | { e: string };

export interface ParsedTable {
  rows: string[][];
  delimiter: string;
}

/** RFC-4180-ish reader: quoted fields, doubled quotes, CRLF, BOM, auto delimiter. */
export function parseDelimited(text: string): ParsedTable {
  const body = text.replace(/^﻿/, '');
  const delimiter = pickDelimiter(body);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;

  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (quoted) {
      if (ch === '"') {
        if (body[i + 1] === '"') {
          field += '"';
          i++;
          continue;
        }
        quoted = false;
        continue;
      }
      field += ch;
      continue;
    }
    if (ch === '"') {
      quoted = true;
      continue;
    }
    if (ch === delimiter) {
      row.push(field);
      field = '';
      continue;
    }
    if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && body[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      continue;
    }
    field += ch;
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  while (rows.length && rows[rows.length - 1].every((c) => c === '')) rows.pop();
  return { rows, delimiter };
}

function pickDelimiter(body: string): string {
  const line = body.split(/\r?\n/, 1)[0] ?? '';
  const counts: [string, number][] = [
    [',', (line.match(/,/g) ?? []).length],
    ['\t', (line.match(/\t/g) ?? []).length],
    [';', (line.match(/;/g) ?? []).length],
  ];
  counts.sort((a, b) => b[1] - a[1]);
  return counts[0][1] > 0 ? counts[0][0] : ',';
}

/** Numbers and ISO dates become typed cells; everything else stays text. */
export function coerce(raw: string): string | number | boolean | null {
  const s = raw.trim();
  if (s === '') return null;
  if (s === 'TRUE' || s === 'FALSE') return s === 'TRUE';
  if (/^-?\d+(?:\.\d+)?$/.test(s) || /^-?\d+(?:[.,]\d{3})*(?:\.\d+)?$/.test(s)) {
    const n = Number(s.replace(/,/g, ''));
    if (Number.isFinite(n) && String(n).length <= 15) return n;
  }
  if (/^-?\d+(?:\.\d+)?%$/.test(s)) return Number(s.slice(0, -1)) / 100;
  if (/^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}([ T]\d{1,2}:\d{2}(:\d{2})?)?$/.test(s)) return s;
  return raw;
}

function escapeField(value: string, delimiter: string): string {
  if (value.includes(delimiter) || value.includes('"') || /[\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

export function tableToDelimited(rows: CsvCell[][], delimiter = ','): string {
  return rows
    .map((row) => row.map((cell) => escapeField(cellToText(cell), delimiter)).join(delimiter))
    .join('\r\n');
}

function cellToText(cell: CsvCell): string {
  if (cell === null || cell === undefined) return '';
  if (typeof cell === 'number') return String(cell);
  if (typeof cell === 'boolean') return cell ? 'TRUE' : 'FALSE';
  if (isError(cell)) return cell.e;
  return String(cell);
}

export function tabToRows(tab: SheetTab, opts: { formulas?: boolean } = {}): CsvCell[][] {
  let maxR = -1;
  let maxC = -1;
  for (const k of Object.keys(tab.cells)) {
    const p = parseKey(k);
    if (!p) continue;
    maxR = Math.max(maxR, p.r);
    maxC = Math.max(maxC, p.c);
  }
  const rows: CsvCell[][] = [];
  for (let r = 0; r <= maxR; r++) {
    const row: CsvCell[] = [];
    for (let c = 0; c <= maxC; c++) {
      const cell = tab.cells[key(r, c)];
      if (!cell) {
        row.push(null);
        continue;
      }
      if (opts.formulas && cell.f) {
        row.push(cell.f);
        continue;
      }
      const v = cell.v ?? null;
      if (typeof v === 'number' && cell.s?.fmt && /yyyy|mm-dd|hh:mm/.test(cell.s.fmt)) {
        row.push(formatValue(v, cell.s.fmt));
        continue;
      }
      row.push(v as Value);
    }
    rows.push(row);
  }
  return rows;
}

export function tableFromDoc(doc: SheetDoc, tabId?: string, opts: { formulas?: boolean } = {}): CsvCell[][] {
  const tab = doc.tabs.find((t) => t.id === tabId) ?? doc.tabs[0];
  return tabToRows(tab, opts);
}

export function docFromTable(rows: string[][], name = 'Sheet1'): SheetDoc {
  const doc: SheetDoc = {
    format: 1,
    active: 't1',
    tabs: [
      {
        id: 't1',
        name,
        rows: Math.max(200, rows.length + 20),
        cols: Math.max(26, Math.max(0, ...rows.map((r) => r.length)) + 6),
        cells: {},
        widths: {},
        heights: {},
        merges: [],
        frozen: { r: 0, c: 0 },
      },
    ],
  };
  const tab = doc.tabs[0];
  rows.forEach((row, r) => {
    row.forEach((raw, c) => {
      const v = coerce(raw);
      if (v === null) return;
      tab.cells[key(r, c)] = typeof v === 'string' && v.startsWith('=') ? { f: v } : { v };
    });
  });
  return doc;
}
