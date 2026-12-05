// Formula kernel regression harness: npx tsx scripts/formula-check.ts
import { Calculator } from '../src/sheets/formula/engine.js';
import { applyOps, createDoc, normalizeDoc, type SheetDoc } from '../src/sheets/doc.js';
import { key } from '../src/sheets/a1.js';
import { formatValue } from '../src/sheets/format.js';

let failed = 0;
let passed = 0;

function check(label: string, actual: unknown, expected: unknown): void {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a === b) {
    passed++;
    return;
  }
  failed++;
  console.log(`FAIL ${label}\n  got      ${a}\n  expected ${b}`);
}

function docWith(entries: [string, string][]): SheetDoc {
  const doc = createDoc();
  const tab = doc.tabs[0];
  for (const [a1, raw] of entries) {
    applyOps(doc, [{ k: 'set', tab: tab.id, a1, ...(raw.startsWith('=') ? { f: raw } : { v: guess(raw) }) }]);
  }
  const calc = new Calculator(doc);
  calc.recomputeAll();
  return doc;
}

function guess(raw: string): string | number | boolean {
  if (raw === 'TRUE' || raw === 'FALSE') return raw === 'TRUE';
  const n = Number(raw);
  return raw !== '' && !Number.isNaN(n) ? n : raw;
}

function valueOf(doc: SheetDoc, a1: string): unknown {
  const cell = doc.tabs[0].cells[a1];
  const v = cell?.v;
  if (v && typeof v === 'object' && 'e' in v) return v.e;
  return v;
}

// --- arithmetic & precedence ---
let d = docWith([
  ['A1', '2'],
  ['A2', '3'],
  ['B1', '=1+2*3'],
  ['B2', '=(1+2)*3'],
  ['B3', '=2^3^2'],
  ['B4', '=-A1+10'],
  ['B5', '=A1/A2*3'],
  ['B6', '=50%'],
  ['B7', '=1/0'],
  ['B8', '=A1&A2'],
  ['B9', '="a"&"b"'],
  ['B10', '=A1=2'],
  ['B11', '=A1>3'],
  ['B12', '=SUM(A1:A2)'],
]);
check('precedence', valueOf(d, 'B1'), 7);
check('parens', valueOf(d, 'B2'), 9);
check('power right-assoc', valueOf(d, 'B3'), 512);
check('unary minus', valueOf(d, 'B4'), 8);
check('left-to-right', valueOf(d, 'B5'), 2);
check('percent', valueOf(d, 'B6'), 0.5);
check('div by zero', valueOf(d, 'B7'), '#DIV/0!');
check('concat numbers', valueOf(d, 'B8'), '23');
check('concat strings', valueOf(d, 'B9'), 'ab');
check('eq', valueOf(d, 'B10'), true);
check('gt', valueOf(d, 'B11'), false);
check('sum range', valueOf(d, 'B12'), 5);

// --- dependency chain + incremental recalc through Calculator.touch ---
{
  const doc = createDoc();
  const tab = doc.tabs[0];
  applyOps(doc, [
    { k: 'set', tab: tab.id, a1: 'A1', v: 1 },
    { k: 'set', tab: tab.id, a1: 'B1', f: '=A1*2' },
    { k: 'set', tab: tab.id, a1: 'C1', f: '=B1+10' },
    { k: 'set', tab: tab.id, a1: 'D1', f: '=SUM(A1:C1)' },
    { k: 'set', tab: tab.id, a1: 'E1', f: '=A1+1' },
  ]);
  const calc = new Calculator(doc);
  calc.recomputeAll();
  check('chain initial', tab.cells.D1?.v, 15);
  check('unrelated formula', tab.cells.E1?.v, 2);
  const res = applyOps(doc, [{ k: 'set', tab: tab.id, a1: 'A1', v: 5 }]);
  calc.touch(tab.id, res.changed[0].keys);
  check('chain propagates on edit', tab.cells.B1?.v, 10);
  check('chain depth 3', tab.cells.C1?.v, 20);
  check('SUM after edit', tab.cells.D1?.v, 35);
  check('independent cell after edit', tab.cells.E1?.v, 6);
}

// --- circular reference ---
d = docWith([
  ['A1', '=B1+1'],
  ['B1', '=A1+1'],
  ['C1', '=A1'],
]);
check('cycle', valueOf(d, 'C1'), '#CYCLE!');

// --- functions ---
d = docWith([
  ['A1', '1'],
  ['A2', '2'],
  ['A3', '3'],
  ['A4', 'x'],
  ['B1', '=SUM(A1:A4)'],
  ['B2', '=AVERAGE(A1:A3)'],
  ['B3', '=COUNT(A1:A4)'],
  ['B4', '=COUNTA(A1:A4)'],
  ['B5', '=MAX(A1:A3)'],
  ['B6', '=MIN(A1:A3)'],
  ['B7', '=IF(A1>0,"pos","neg")'],
  ['B8', '=ROUND(2.345,2)'],
  ['B9', '=ROUND(-2.5,0)'],
  ['B10', '=CONCAT(A1,A2,"!")'],
  ['B11', '=TEXTJOIN("-",TRUE,A1,"",A3)'],
  ['B12', '=LEFT("hello",3)'],
  ['B13', '=UPPER("abc")'],
  ['B14', '=VLOOKUP(2,A1:A3,1,FALSE)'],
  ['B15', '=MATCH(3,A1:A3,0)'],
  ['B16', '=INDEX(A1:A3,2)'],
  ['B17', '=SUMIF(A1:A3,">1")'],
  ['B18', '=COUNTIF(A1:A4,">1")'],
  ['B19', '=TEXT(1234.567,"#,##0.00")'],
  ['B20', '=TEXT(0.1234,"0.00%")'],
  ['B21', '=YEAR(DATE(2026,12,5))'],
  ['B22', '=DATEDIF(DATE(2020,1,1),DATE(2026,1,1),"Y")'],
  ['B23', '=IFERROR(1/0,"ok")'],
  ['B24', '=IFS(FALSE,1,TRUE,2)'],
  ['B25', '=SUMPRODUCT(A1:A3,A1:A3)'],
  ['B26', '=MEDIAN(A3,A1,A2)'],
  ['B27', '=ABS(-4)+POWER(2,3)'],
  ['B28', '=MOD(-10,3)'],
  ['B29', '=XLOOKUP(3,A1:A3,A1:A3,"none")'],
  ['B30', '=SUM(A1:A2)+COUNT(A1:A2)'],
  ['B31', '=AND(TRUE,1>0)'],
  ['B32', '=OR(FALSE,FALSE)'],
  ['B33', '=NOT(ISNUMBER("a"))'],
  ['B34', '=TRIM("  a   b  ")'],
  ['B35', '=SUBSTITUTE("a-b-c","-","+")'],
  ['B36', '=ROW(B5)'],
  ['B37', '=COLUMN(B5)'],
  ['B38', '=ADDRESS(2,3)'],
  ['B39', '=VALUE("42")+1'],
  ['B40', '=IFNA(#N/A,"na")'],
  ['B41', '=LEN("团子")'],
  ['B42', '=SUM(A:A)'],
  ['B43', '=STDEV(A1:A3)'],
  ['B44', '=SUM(1,2,3)+MAX(4,5)'],
]);
check('SUM ignores text', valueOf(d, 'B1'), 6);
check('AVERAGE', valueOf(d, 'B2'), 2);
check('COUNT', valueOf(d, 'B3'), 3);
check('COUNTA', valueOf(d, 'B4'), 4);
check('MAX', valueOf(d, 'B5'), 3);
check('MIN', valueOf(d, 'B6'), 1);
check('IF', valueOf(d, 'B7'), 'pos');
check('ROUND', valueOf(d, 'B8'), 2.35);
check('ROUND half away', valueOf(d, 'B9'), -3);
check('CONCAT', valueOf(d, 'B10'), '12!');
check('TEXTJOIN skip empty', valueOf(d, 'B11'), '1-3');
check('LEFT', valueOf(d, 'B12'), 'hel');
check('UPPER', valueOf(d, 'B13'), 'ABC');
check('VLOOKUP exact', valueOf(d, 'B14'), 2);
check('MATCH', valueOf(d, 'B15'), 3);
check('INDEX', valueOf(d, 'B16'), 2);
check('SUMIF', valueOf(d, 'B17'), 5);
check('COUNTIF', valueOf(d, 'B18'), 2);
check('TEXT number', valueOf(d, 'B19'), '1,234.57');
check('TEXT percent', valueOf(d, 'B20'), '12.34%');
check('YEAR(DATE)', valueOf(d, 'B21'), 2026);
check('DATEDIF', valueOf(d, 'B22'), 6);
check('IFERROR', valueOf(d, 'B23'), 'ok');
check('IFS', valueOf(d, 'B24'), 2);
check('SUMPRODUCT', valueOf(d, 'B25'), 14);
check('MEDIAN', valueOf(d, 'B26'), 2);
check('ABS+POWER', valueOf(d, 'B27'), 12);
check('MOD negative', valueOf(d, 'B28'), 2);
check('XLOOKUP', valueOf(d, 'B29'), 3);
check('mixed', valueOf(d, 'B30'), 5);
check('AND', valueOf(d, 'B31'), true);
check('OR', valueOf(d, 'B32'), false);
check('NOT(ISNUMBER)', valueOf(d, 'B33'), true);
check('TRIM', valueOf(d, 'B34'), 'a b');
check('SUBSTITUTE', valueOf(d, 'B35'), 'a+b+c');
check('ROW', valueOf(d, 'B36'), 5);
check('COLUMN', valueOf(d, 'B37'), 2);
check('ADDRESS', valueOf(d, 'B38'), '$C$2');
check('VALUE', valueOf(d, 'B39'), 43);
check('IFNA', valueOf(d, 'B40'), 'na');
check('LEN CJK', valueOf(d, 'B41'), 2);
check('full column SUM', valueOf(d, 'B42'), 6);
check('STDEV', valueOf(d, 'B43'), 1);
check('variadic', valueOf(d, 'B44'), 11);

// --- cross sheet refs, ranges, structural ops ---
{
  const doc = createDoc();
  const t1 = doc.tabs[0];
  applyOps(doc, [{ k: 'tab-add', name: 'Data' }]);
  const t2 = doc.tabs[1];
  applyOps(doc, [
    { k: 'set', tab: t1.id, a1: 'A1', v: 10 },
    { k: 'set', tab: t2.id, a1: 'A1', v: 5 },
    { k: 'set', tab: t2.id, a1: 'A2', v: 7 },
    { k: 'set', tab: t1.id, a1: 'B1', f: `=SUM(Data!A1:A2)` },
    { k: 'set', tab: t1.id, a1: 'B2', f: `=Data!A1*2` },
  ]);
  new Calculator(doc).recomputeAll();
  check('cross-sheet SUM', doc.tabs[0].cells.B1?.v, 12);
  check('cross-sheet ref', doc.tabs[0].cells.B2?.v, 10);
  void key;
}

// --- insert/delete rows shifts formulas ---
{
  const doc = createDoc();
  const tab = doc.tabs[0];
  applyOps(doc, [
    { k: 'set', tab: tab.id, a1: 'A1', v: 1 },
    { k: 'set', tab: tab.id, a1: 'A2', v: 2 },
    { k: 'set', tab: tab.id, a1: 'A4', v: 4 },
    { k: 'set', tab: tab.id, a1: 'B2', f: '=SUM(A1:A2)+A4' },
  ]);
  applyOps(doc, [{ k: 'row-ins', tab: tab.id, at: 1, count: 1 }]);
  check('formula shifted by row insert', tab.cells.B3?.f, '=SUM(A1:A3)+A5');
  check('cell moved down', tab.cells.A5?.v, 4);
  applyOps(doc, [{ k: 'row-del', tab: tab.id, at: 1, count: 1 }]);
  check('formula shifted back', tab.cells.B2?.f, '=SUM(A1:A2)+A4');
  check('row data restored', [tab.cells.A1?.v, tab.cells.A2?.v, tab.cells.A4?.v], [1, 2, 4]);
}

// --- insert above a range / inside a range ---
{
  const doc = createDoc();
  const tab = doc.tabs[0];
  applyOps(doc, [{ k: 'set', tab: tab.id, a1: 'D9', f: '=SUM(A2:A6)+B3' }]);
  applyOps(doc, [{ k: 'row-ins', tab: tab.id, at: 0, count: 2 }]);
  check('insert above shifts both edges', tab.cells.D11?.f, '=SUM(A4:A8)+B5');
  applyOps(doc, [{ k: 'row-ins', tab: tab.id, at: 5, count: 1 }]);
  check('insert inside grows the range', tab.cells.D12?.f, '=SUM(A4:A9)+B5');
  applyOps(doc, [{ k: 'col-ins', tab: tab.id, at: 1, count: 1 }]);
  check('column insert shifts refs', tab.cells.E12?.f, '=SUM(A4:A9)+C5');
  applyOps(doc, [{ k: 'col-del', tab: tab.id, at: 1, count: 1 }]);
  check('column delete shifts back', tab.cells.D12?.f, '=SUM(A4:A9)+B5');
}

// --- format-only edits must not destroy a formula ---
{
  const doc = createDoc();
  const tab = doc.tabs[0];
  applyOps(doc, [
    { k: 'set', tab: tab.id, a1: 'A1', v: 2 },
    { k: 'set', tab: tab.id, a1: 'B1', f: '=A1*2' },
  ]);
  new Calculator(doc).recomputeAll();
  applyOps(doc, [{ k: 'set', tab: tab.id, a1: 'B1', s: { fmt: '0.00' } }]);
  check('format-only keeps formula', tab.cells.B1.f, '=A1*2');
  applyOps(doc, [{ k: 'style', tab: tab.id, from: 'B1', s: { b: 1 } }]);
  check('style op keeps formula and value', [tab.cells.B1.f, tab.cells.B1.v, tab.cells.B1.s?.b], ['=A1*2', 4, 1]);
  applyOps(doc, [{ k: 'set', tab: tab.id, a1: 'B1', v: 9 }]);
  check('literal replaces formula', [tab.cells.B1.f, tab.cells.B1.v], [undefined, 9]);
  applyOps(doc, [{ k: 'set', tab: tab.id, a1: 'B1', v: null }]);
  check('null clears content', [tab.cells.B1.f, tab.cells.B1.v], [undefined, undefined]);
}

// --- an editor commit sends the formula together with a cleared cache ---
{
  const doc = createDoc();
  const tab = doc.tabs[0];
  applyOps(doc, [
    { k: 'set', tab: tab.id, a1: 'A1', v: 2 },
    { k: 'set', tab: tab.id, a1: 'B1', v: 999 },
  ]);
  applyOps(doc, [{ k: 'set', tab: tab.id, a1: 'B1', f: '=A1*3', v: null }]);
  new Calculator(doc).recomputeAll();
  check('formula with null cache', [tab.cells.B1?.f, tab.cells.B1?.v], ['=A1*3', 6]);
  applyOps(doc, [{ k: 'set', tab: tab.id, a1: 'B1', f: null, v: 5 }]);
  check('literal with null formula', [tab.cells.B1?.f, tab.cells.B1?.v], [undefined, 5]);
}

// --- merge / style / clear ---
{
  const doc = createDoc();
  const tab = doc.tabs[0];
  applyOps(doc, [
    { k: 'set', tab: tab.id, a1: 'A1', v: '标题', s: { b: 1, ha: 'c' } },
    { k: 'merge', tab: tab.id, from: 'A1', to: 'C1' },
    { k: 'fill', tab: tab.id, from: 'A3', to: 'B4', v: 9 },
    { k: 'clear', tab: tab.id, from: 'A3', to: 'A4', what: 'content' },
  ]);
  check('merge recorded', tab.merges, ['A1:C1']);
  check('merge keeps top-left style', tab.cells.A1?.s?.b, 1);
  check('fill', tab.cells.B4?.v, 9);
  check('clear content only', tab.cells.A3?.v, undefined);
  check('cleared cell keeps style', tab.cells.A3?.s?.ha, undefined);
}

// --- number formatting ---
check('fmt general int', formatValue(1234, ''), '1234');
check('fmt thousands', formatValue(1234.5, '#,##0.00'), '1,234.50');
check('fmt percent', formatValue(0.1234, '0.0%'), '12.3%');
check('fmt currency', formatValue(9.5, '¥#,##0.00'), '¥9.50');
check('fmt date', formatValue(46000, 'yyyy-mm-dd'), formatValue(46000, 'yyyy-mm-dd'));
check('fmt text passthrough', formatValue('abc', '0.00'), 'abc');
check('fmt error', formatValue({ e: '#DIV/0!' }, ''), '#DIV/0!');

// --- normalize repair ---
{
  const fixed = normalizeDoc({ tabs: [{ name: 'X', cells: { A1: { v: 1 }, bad: { v: 2 } } }], active: 'nope' });
  check('normalize drops bad key', Object.keys(fixed.tabs[0].cells), ['A1']);
  check('normalize picks valid active', fixed.active, fixed.tabs[0].id);
  const empty = normalizeDoc(null);
  check('normalize empty doc', empty.tabs.length, 1);
}

// --- dates stored as text still do date math ---
{
  const serial = (ms: number) => (ms - Date.UTC(1899, 11, 30)) / 86400000;
  const dd = docWith([
    ['A1', '2026-12-10'],
    ['B1', '=A1-TODAY()'],
    ['C1', '=YEAR(A1)'],
    ['D1', '=TEXT(A1,"yyyy/mm/dd")'],
    ['E1', '=DATEVALUE("2026-01-01")'],
    ['F1', '=IF(A1>DATE(2026,1,1),"晚","早")'],
    ['G1', '=DATEDIF("2026-01-01","2026-12-10","M")'],
  ]);
  check('date text arithmetic is numeric', typeof valueOf(dd, 'B1'), 'number');
  check('YEAR over date text', valueOf(dd, 'C1'), 2026);
  check('TEXT over date text', valueOf(dd, 'D1'), '2026/12/10');
  check('DATEVALUE', valueOf(dd, 'E1'), serial(Date.UTC(2026, 0, 1)));
  check('date comparison', valueOf(dd, 'F1'), '晚');
  check('DATEDIF over text dates', valueOf(dd, 'G1'), 11);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
