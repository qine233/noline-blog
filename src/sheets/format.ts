import { dateSerial, EXCEL_EPOCH_MS, type Value } from './formula/types.js';
import { isError } from './formula/types.js';

export { EXCEL_EPOCH_MS };

export function toSerial(date: Date): number {
  return (date.getTime() - EXCEL_EPOCH_MS) / 86400000;
}

export function fromSerial(serial: number): Date {
  return new Date(EXCEL_EPOCH_MS + Math.round(serial * 86400000));
}

const CURRENCY: Record<string, string> = {
  CNY: '¥',
  RMB: '¥',
  JPY: '¥',
  USD: '$',
  EUR: '€',
  GBP: '£',
  HKD: 'HK$',
};

/**
 * Number formats are a fixed menu rather than full Excel pattern parsing:
 * the token list below covers what people actually pick from a toolbar.
 */
export const NUMBER_FORMATS = [
  { code: '', label: '自动' },
  { code: '0', label: '整数 1' },
  { code: '0.00', label: '两位小数 1.00' },
  { code: '#,##0', label: '千分位 1,000' },
  { code: '#,##0.00', label: '千分位两位 1,000.00' },
  { code: '0%', label: '百分比 12%' },
  { code: '0.00%', label: '百分比两位 12.34%' },
  { code: '0.0E+00', label: '科学计数 1.2E+03' },
  { code: '¥#,##0.00', label: '人民币 ¥1,234.00' },
  { code: '$#,##0.00', label: '美元 $1,234.00' },
  { code: 'yyyy-mm-dd', label: '日期 2026-12-05' },
  { code: 'yyyy/mm/dd hh:mm', label: '日期时间 2026-12-05 14:30' },
  { code: 'mm-dd', label: '短日期 12-05' },
  { code: 'hh:mm', label: '时间 14:30' },
  { code: '@', label: '文本' },
] as const;

const DATE_CODES = new Set(['yyyy-mm-dd', 'yyyy/mm/dd hh:mm', 'mm-dd', 'hh:mm', 'yyyy/mm/dd']);

export function isDateFormat(fmt?: string): boolean {
  return !!fmt && DATE_CODES.has(fmt);
}

function pad(n: number, len = 2): string {
  return String(Math.trunc(Math.abs(n))).padStart(len, '0');
}

function groupDigits(intPart: string, sep: string): string {
  const neg = intPart.startsWith('-');
  const body = neg ? intPart.slice(1) : intPart;
  const out: string[] = [];
  for (let i = body.length; i > 0; i -= 3) out.unshift(body.slice(Math.max(0, i - 3), i));
  return `${neg ? '-' : ''}${out.join(sep)}`;
}

function applyPattern(n: number, fmt: string): string {
  if (fmt === '0.0E+00') {
    if (n === 0) return '0.0E+00';
    const exp = Math.floor(Math.log10(Math.abs(n)));
    const mant = n / Math.pow(10, exp);
    return `${mant.toFixed(1)}E${exp >= 0 ? '+' : '-'}${pad(Math.abs(exp))}`;
  }
  const percent = fmt.endsWith('%');
  const scaled = percent ? n * 100 : n;
  const decimals = /0\.(0+)$/.exec(fmt)?.[1]?.length ?? (/\.(0+)/.exec(fmt)?.[1].length ?? 0);
  const grouping = fmt.includes(',');
  const symbolMatch = /^(¥|\$|€|£|HK\$)/.exec(fmt);
  const symbol = symbolMatch ? symbolMatch[1] : '';
  let s = Math.abs(scaled).toFixed(decimals);
  if (grouping) {
    const [i, d] = s.split('.');
    s = groupDigits(i, ',') + (d ? `.${d}` : '');
  }
  const sign = scaled < 0 ? '-' : '';
  return `${symbol}${sign}${s}${percent ? '%' : ''}`;
}

function formatDate(serial: number, fmt: string): string {
  const d = fromSerial(serial);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth() + 1;
  const day = d.getUTCDate();
  const hh = d.getUTCHours();
  const mm = d.getUTCMinutes();
  const ss = d.getUTCSeconds();
  switch (fmt) {
    case 'yyyy-mm-dd':
      return `${y}-${pad(m)}-${pad(day)}`;
    case 'yyyy/mm/dd':
      return `${y}/${pad(m)}/${pad(day)}`;
    case 'yyyy/mm/dd hh:mm':
      return `${y}/${pad(m)}/${pad(day)} ${pad(hh)}:${pad(mm)}`;
    case 'mm-dd':
      return `${pad(m)}-${pad(day)}`;
    case 'hh:mm':
      return `${pad(hh)}:${pad(mm)}`;
    default:
      return `${y}-${pad(m)}-${pad(day)} ${pad(hh)}:${pad(mm)}:${pad(ss)}`;
  }
}

/** Turns an ISO-ish text cell into a date serial so date formats can render it. */
export function parseDateSerial(input: string): number | null {
  return dateSerial(input);
}

export function formatValue(v: Value, fmt?: string): string {
  if (v === null || v === undefined) return '';
  if (isError(v)) return v.e;
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (fmt === '@') return String(v);
  if (typeof v === 'number') {
    if (isDateFormat(fmt)) return formatDate(v, fmt!);
    if (!fmt) return formatNumber(v);
    return applyPattern(v, fmt);
  }
  const asText = String(v);
  if (isDateFormat(fmt)) {
    const serial = parseDateSerial(asText);
    if (serial !== null) return formatDate(serial, fmt!);
  }
  if (fmt && fmt !== '@') {
    const n = Number(asText.replace(/[,\s¥$€£]/g, ''));
    if (!Number.isNaN(n) && /^[-+]?[0-9.,$€£%\s]+$/.test(asText)) return applyPattern(n, fmt);
  }
  return asText;
}

/** General format: keeps significant digits without float noise. */
export function formatNumber(n: number): string {
  if (!Number.isFinite(n)) return n > 0 ? '∞' : '-∞';
  if (Number.isInteger(n)) return Math.abs(n) >= 1e15 ? n.toExponential(6) : String(n);
  const abs = Math.abs(n);
  if (abs !== 0 && (abs < 1e-9 || abs >= 1e15)) return n.toExponential(6);
  const fixed = n.toFixed(10);
  return fixed.replace(/0+$/, '').replace(/\.$/, '');
}
