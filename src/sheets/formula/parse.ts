import { tokenize, type Token } from './token.js';

export type Node =
  | { k: 'num'; v: number }
  | { k: 'str'; v: string }
  | { k: 'bool'; v: boolean }
  | { k: 'err'; v: string }
  | { k: 'ref'; r: number; c: number; ar: boolean; ac: boolean; sheet?: string }
  | { k: 'range'; r1: number; c1: number; r2: number; c2: number; sheet?: string; open?: 'col' | 'row' }
  | { k: 'call'; name: string; args: Node[] }
  | { k: 'bin'; op: string; l: Node; r: Node }
  | { k: 'un'; op: string; x: Node }
  | { k: 'pct'; x: Node }
  | { k: 'array'; rows: Node[][] }
  | { k: 'name'; v: string };

const ERROR_LITERALS = new Set([
  '#DIV/0!',
  '#VALUE!',
  '#REF!',
  '#NAME?',
  '#N/A',
  '#NUM!',
  '#NULL!',
  '#CYCLE!',
  '#ERROR!',
]);

const COMPARISON = ['=', '<', '>', '<=', '>=', '<>'];

class Parser {
  private pos = 0;
  constructor(private toks: Token[]) {}

  private peek(): Token {
    return this.toks[this.pos] ?? { k: 'eoi', raw: '', s: 0, e: 0 };
  }

  private next(): Token {
    return this.toks[this.pos++] ?? { k: 'eoi', raw: '', s: 0, e: 0 };
  }

  private is(kind: Token['k'], str?: string): boolean {
    const t = this.peek();
    return t.k === kind && (str === undefined || t.str === str);
  }

  parse(): Node {
    const node = this.binary(0);
    if (!this.is('eoi')) throw new Error(`unexpected "${this.peek().raw}"`);
    return node;
  }

  private binary(level: number): Node {
    const levels: string[][] = [COMPARISON, ['&'], ['+', '-'], ['*', '/'], ['^']];
    const ops = levels[level];
    if (!ops) return this.unary();
    let left = this.binary(level + 1);
    for (;;) {
      const t = this.peek();
      if (t.k !== 'op' || !ops.includes(t.str!)) break;
      this.next();
      // Excel binds "^" to the right: 2^3^2 is 2^(3^2).
      const right = t.str === '^' ? this.binary(level) : this.binary(level + 1);
      left = { k: 'bin', op: t.str!, l: left, r: right };
    }
    return left;
  }

  private unary(): Node {
    if (this.is('op', '-') || this.is('op', '+')) {
      const op = this.next().str!;
      return { k: 'un', op, x: this.unary() };
    }
    return this.postfix();
  }

  private postfix(): Node {
    let x = this.primary();
    while (this.is('pct')) {
      this.next();
      x = { k: 'pct', x };
    }
    return x;
  }

  /** A ref-shaped token, optionally qualified with "Sheet!". */
  private endpoint(): { tok: Token; sheet?: string } | null {
    let sheet: string | undefined;
    if (this.is('sheet')) {
      sheet = this.next().str;
      // The tokenizer swallows the "!", except for quoted sheet names.
      if (this.is('op', '!')) this.next();
    }
    const tok = this.peek();
    if (tok.k !== 'ref' && tok.k !== 'col' && tok.k !== 'num') return null;
    this.next();
    return { tok, sheet };
  }

  private startsRefLike(): boolean {
    const t = this.peek();
    if (t.k === 'ref' || t.k === 'col' || t.k === 'sheet') return true;
    // "1:3" is a whole-row range, so a number may still open a reference.
    return t.k === 'num' && this.toks[this.pos + 1]?.k === 'colon';
  }

  private rangeOrRef(): Node {
    const first = this.endpoint();
    if (!first) throw new Error('expected a cell reference');
    if (!this.is('colon')) return this.toRef(first.tok, first.sheet);
    this.next();
    const second = this.endpoint();
    if (!second) throw new Error('expected a cell reference after :');
    return this.toRange(first.tok, second.tok, first.sheet ?? second.sheet);
  }

  private tokenRC(t: Token): { r: number; c: number } {
    if (t.k === 'ref' && t.ref) return { r: t.ref.r, c: t.ref.c };
    if (t.k === 'col') return { r: 0, c: t.c! };
    return { r: t.n! - 1, c: 0 };
  }

  private toRef(t: Token, sheet?: string): Node {
    if (t.k === 'ref' && t.ref) {
      return { k: 'ref', r: t.ref.r, c: t.ref.c, ar: t.ref.ar, ac: t.ref.ac, sheet };
    }
    if (t.k === 'col') {
      return { k: 'range', r1: 0, c1: t.c!, r2: 0, c2: t.c!, sheet, open: 'col' };
    }
    return { k: 'range', r1: t.n! - 1, c1: 0, r2: t.n! - 1, c2: 0, sheet, open: 'row' };
  }

  private toRange(a: Token, b: Token, sheet?: string): Node {
    const one = this.tokenRC(a);
    const two = this.tokenRC(b);
    if (a.k === 'col' || b.k === 'col') {
      return { k: 'range', r1: 0, c1: Math.min(one.c, two.c), r2: 0, c2: Math.max(one.c, two.c), sheet, open: 'col' };
    }
    if (a.k === 'num' || b.k === 'num') {
      return { k: 'range', r1: Math.min(one.r, two.r), c1: 0, r2: Math.max(one.r, two.r), c2: 0, sheet, open: 'row' };
    }
    return {
      k: 'range',
      r1: Math.min(one.r, two.r),
      c1: Math.min(one.c, two.c),
      r2: Math.max(one.r, two.r),
      c2: Math.max(one.c, two.c),
      sheet,
    };
  }

  private primary(): Node {
    if (this.startsRefLike()) return this.rangeOrRef();

    const t = this.peek();

    if (this.is('lp')) {
      this.next();
      const inner = this.binary(0);
      if (!this.is('rp')) throw new Error('expected )');
      this.next();
      return inner;
    }

    if (this.is('brace')) {
      this.next();
      const rows: Node[][] = [];
      let row: Node[] = [];
      for (;;) {
        if (this.is('brace')) {
          this.next();
          break;
        }
        if (this.is('op', ';') || this.is('op', '|')) {
          this.next();
          rows.push(row);
          row = [];
          continue;
        }
        if (this.is('comma')) {
          this.next();
          continue;
        }
        row.push(this.binary(0));
      }
      rows.push(row);
      return { k: 'array', rows };
    }

    if (t.k === 'num') {
      this.next();
      return { k: 'num', v: t.n! };
    }
    if (t.k === 'str') {
      this.next();
      return { k: 'str', v: t.str! };
    }
    if (t.k === 'id') {
      this.next();
      const name = t.str!;
      if (ERROR_LITERALS.has(name)) return { k: 'err', v: name };
      if (name === 'TRUE') return { k: 'bool', v: true };
      if (name === 'FALSE') return { k: 'bool', v: false };
      if (this.is('lp')) {
        this.next();
        const args: Node[] = [];
        if (!this.is('rp')) {
          for (;;) {
            args.push(this.binary(0));
            if (this.is('comma')) {
              this.next();
              continue;
            }
            break;
          }
        }
        if (!this.is('rp')) throw new Error(`expected ) to close ${name}(`);
        this.next();
        return { k: 'call', name, args };
      }
      return { k: 'name', v: name };
    }
    throw new Error(`unexpected token "${t.raw}"`);
  }
}

export function parseFormula(src: string): Node {
  const formula = src.startsWith('=') ? src.slice(1) : src;
  return new Parser(tokenize(formula)).parse();
}

export function parseFormulaSafe(src: string): { node?: Node; error?: string } {
  try {
    return { node: parseFormula(src) };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

/** Visits every node; used to harvest references for the dependency graph. */
export function walk(node: Node, visit: (n: Node) => void): void {
  visit(node);
  switch (node.k) {
    case 'call':
      node.args.forEach((a) => walk(a, visit));
      break;
    case 'bin':
      walk(node.l, visit);
      walk(node.r, visit);
      break;
    case 'un':
    case 'pct':
      walk(node.x, visit);
      break;
    case 'array':
      node.rows.forEach((r) => r.forEach((n) => walk(n, visit)));
      break;
    default:
      break;
  }
}
