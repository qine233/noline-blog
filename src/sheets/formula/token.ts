import { colIndex, parseRefText, type Ref } from '../a1.js';

export type TokenKind =
  | 'num'
  | 'str'
  | 'sheet'
  | 'ref'
  | 'col'
  | 'id'
  | 'op'
  | 'lp'
  | 'rp'
  | 'comma'
  | 'colon'
  | 'pct'
  | 'brace'
  | 'eoi';

export interface Token {
  k: TokenKind;
  /** Raw source slice, kept so reference rewrites can splice in place. */
  raw: string;
  s: number;
  e: number;
  n?: number;
  str?: string;
  ref?: Ref;
  c?: number;
}

export class FormulaSyntaxError extends Error {}

const ID_CHARS = /[A-Za-z0-9_.$]/;
const OPERATORS = ['<=', '>=', '<>', '+', '-', '*', '/', '^', '&', '=', '<', '>', '%', '!', ':', ';', ',', '(', ')', '{', '}'];

function classify(raw: string): Token | null {
  const ref = parseRefText(raw);
  if (ref) return { k: 'ref', raw, s: 0, e: 0, ref };
  const c = colIndex(raw);
  if (/^[A-Za-z]{1,3}$/.test(raw) && c >= 0) return { k: 'col', raw, s: 0, e: 0, c };
  if (/^[1-9][0-9]*$/.test(raw)) return { k: 'num', raw, s: 0, e: 0, n: Number(raw) };
  return null;
}

export function tokenize(src: string): Token[] {
  const out: Token[] = [];
  let i = 0;

  while (i < src.length) {
    const ch = src[i];
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      i++;
      continue;
    }
    const start = i;

    if (ch === '"' || ch === "'") {
      const quote = ch;
      let s = '';
      i++;
      let closed = false;
      while (i < src.length) {
        if (src[i] === quote) {
          if (src[i + 1] === quote) {
            s += quote;
            i += 2;
            continue;
          }
          i++;
          closed = true;
          break;
        }
        s += src[i++];
      }
      if (!closed) throw new FormulaSyntaxError(`unclosed ${quote} quote`);
      let after = i;
      while (src[after] === ' ') after++;
      // Only 'Sheet Name'!A1 swallows the bang here; "text" stays a literal.
      if (quote === "'") i = src[after] === '!' ? after + 1 : i;
      out.push({ k: quote === '"' ? 'str' : 'sheet', raw: src.slice(start, i), s: start, e: i, str: s });
      continue;
    }

    if (ch === '#') {
      i++;
      while (i < src.length && /[A-Za-z0-9/!?]/.test(src[i])) i++;
      out.push({ k: 'id', raw: src.slice(start, i), s: start, e: i, str: src.slice(start, i) });
      continue;
    }

    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(src[i + 1] ?? ''))) {
      while (i < src.length && /[0-9.]/.test(src[i])) i++;
      if (src[i] === 'e' || src[i] === 'E') {
        const save = i;
        i++;
        if (src[i] === '+' || src[i] === '-') i++;
        if (/[0-9]/.test(src[i] ?? '')) {
          while (i < src.length && /[0-9]/.test(src[i])) i++;
        } else {
          i = save;
        }
      }
      const raw = src.slice(start, i);
      const n = Number(raw);
      if (Number.isNaN(n)) throw new FormulaSyntaxError(`bad number "${raw}"`);
      out.push({ k: 'num', raw, s: start, e: i, n });
      continue;
    }

    if (/[A-Za-z_$]/.test(ch)) {
      while (i < src.length && ID_CHARS.test(src[i])) i++;
      const raw = src.slice(start, i);
      let j = i;
      while (j < src.length && src[j] === ' ') j++;
      if (src[j] === '!') {
        out.push({ k: 'sheet', raw: src.slice(start, j + 1), s: start, e: j + 1, str: raw });
        i = j + 1;
        continue;
      }
      // "A1" followed by "(" is a function call, not a cell reference.
      const asRef = src[j] !== '(' ? classify(raw) : null;
      if (asRef) out.push({ ...asRef, raw, s: start, e: i });
      else out.push({ k: 'id', raw, s: start, e: i, str: raw.toUpperCase() });
      continue;
    }

    const op = OPERATORS.find((o) => src.startsWith(o, i));
    if (!op) throw new FormulaSyntaxError(`unexpected "${ch}" at ${i}`);
    i += op.length;
    const kind: TokenKind =
      op === '(' ? 'lp' :
      op === ')' ? 'rp' :
      op === ',' ? 'comma' :
      op === ':' ? 'colon' :
      op === '%' ? 'pct' :
      op === '{' || op === '}' ? 'brace' :
      'op';
    out.push({ k: kind, raw: op, s: start, e: i, str: op });
  }

  out.push({ k: 'eoi', raw: '', s: src.length, e: src.length });
  return out;
}
