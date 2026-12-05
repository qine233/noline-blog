import { createDoc, newTab, type SheetDoc, type SheetTab } from './doc.js';
import { key } from './a1.js';

export interface Template {
  id: string;
  name: string;
  hint: string;
  build: () => SheetDoc;
}

function fill(tab: SheetDoc['tabs'][0], rows: (string | number | null)[][], styles: Record<string, unknown> = {}): void {
  rows.forEach((row, r) => {
    row.forEach((v, c) => {
      if (v === null || v === '') return;
      const k = key(r, c);
      const cell = tab.cells[k] ?? {};
      if (typeof v === 'string' && v.startsWith('=')) cell.f = v;
      else cell.v = v;
      if (styles[k]) cell.s = styles[k] as never;
      tab.cells[k] = cell;
    });
  });
  tab.rows = Math.max(tab.rows, rows.length + 12);
  tab.cols = Math.max(tab.cols, Math.max(0, ...rows.map((r) => r.length)) + 2);
}

const HEAD = { b: 1, bg: '#f4e7d3', ha: 'c' } as const;
const MONEY = { fmt: '¥#,##0.00' } as const;
const PCT = { fmt: '0.0%' } as const;

function budget(): SheetDoc {
  const doc = createDoc();
  doc.tabs[0].name = '月度预算';
  fill(
    doc.tabs[0],
    [
      ['类目', '预算', '实际', '差额', '执行率'],
      ['房租', 3200, 3200, '=B2-C2', '=C2/B2'],
      ['餐饮', 1800, 2140.5, '=B3-C3', '=C3/B3'],
      ['交通', 600, 415, '=B4-C4', '=C4/B4'],
      ['订阅服务', 268, 322, '=B5-C5', '=C5/B5'],
      ['娱乐', 800, 640, '=B6-C6', '=C6/B6'],
      ['合计', '=SUM(B2:B6)', '=SUM(C2:C6)', '=SUM(D2:D6)', '=C7/B7'],
      [],
      ['超支类目数', '=COUNTIF(E2:E6,">1")'],
      ['最大单笔', '=MAX(C2:C6)'],
      ['结余', '=B7-C7'],
    ],
    {
      A1: HEAD,
      B1: HEAD,
      C1: HEAD,
      D1: HEAD,
      E1: HEAD,
      B2: MONEY,
      B3: MONEY,
      B4: MONEY,
      B5: MONEY,
      B6: MONEY,
      B7: { ...MONEY, b: 1 },
      C2: MONEY,
      C3: MONEY,
      C4: MONEY,
      C5: MONEY,
      C6: MONEY,
      C7: { ...MONEY, b: 1 },
      D2: MONEY,
      D3: MONEY,
      D4: MONEY,
      D5: MONEY,
      D6: MONEY,
      D7: { ...MONEY, b: 1 },
      E2: PCT,
      E3: PCT,
      E4: PCT,
      E5: PCT,
      E6: PCT,
      E7: PCT,
      B13: MONEY,
      C13: MONEY,
    },
  );
  doc.tabs[0].frozen = { r: 1, c: 1 };
  doc.tabs[0].widths = { 0: 130, 1: 110, 2: 110, 3: 110, 4: 90 };
  return doc;
}

function tracker(): SheetDoc {
  const doc = createDoc();
  doc.tabs[0].name = '任务';
  fill(
    doc.tabs[0],
    [
      ['任务', '负责人', '状态', '开始', '截止', '进度', '剩余天数', '逾期'],
      ['表格内核', '我', '进行中', '2026-11-20', '2026-12-10', 0.7, '=E2-TODAY()', '=IF(G2<0,"是","否")'],
      ['版本管理', '我', '已完成', '2026-11-22', '2026-11-30', 1, '=E3-TODAY()', '=IF(G3<0,"是","否")'],
      ['实时同步', '我', '未开始', '2026-12-01', '2026-12-20', 0, '=E4-TODAY()', '=IF(G4<0,"是","否")'],
      ['函数扩展', '团子', '进行中', '2026-12-02', '2026-12-18', 0.3, '=E5-TODAY()', '=IF(G5<0,"是","否")'],
      [],
      ['完成度', '=SUM(F2:F5)/4'],
      ['进行中', '=COUNTIF(C2:C5,"进行中")'],
      ['逾期任务', '=COUNTIF(H2:H5,"是")'],
    ],
    {
      A1: HEAD,
      B1: HEAD,
      C1: HEAD,
      D1: HEAD,
      E1: HEAD,
      F1: HEAD,
      G1: HEAD,
      H1: HEAD,
      F2: PCT,
      F3: PCT,
      F4: PCT,
      F5: PCT,
      F7: PCT,
      B7: { b: 1, fmt: '0.0%' },
    },
  );
  doc.tabs[0].frozen = { r: 1, c: 0 };
  doc.tabs[0].widths = { 0: 140, 1: 90, 2: 90, 3: 100, 4: 100, 5: 80, 6: 90, 7: 70 };

  const tab2: SheetTab = { ...doc.tabs[0], id: 'tlog', name: '日志', cells: {}, widths: {}, heights: {}, merges: [], frozen: { r: 0, c: 0 } };
  fill(tab2, [
    ['日期', '记录', '耗时'],
    ['2026-12-01', '写完词法与语法分析', 3],
    ['2026-12-02', '函数库第一批', 4],
    ['2026-12-03', '依赖图与增量重算', 5],
    ['合计', '=SUM(C2:C4)', ''],
  ]);
  tab2.cells.C5 = { f: '=COUNTA(A2:A4)', s: { b: 1 } };
  doc.tabs.push(tab2);
  return doc;
}

function kanban(): SheetDoc {
  const doc = createDoc();
  doc.tabs[0].name = '指标';
  fill(
    doc.tabs[0],
    [
      ['指标', '上期', '本期', '环比'],
      ['访问', 12480, 15230, '=(C2-B2)/B2'],
      ['注册', 320, 412, '=(C3-B3)/B3'],
      ['付费', 41, 63, '=(C4-B4)/B4'],
      ['留存', 0.62, 0.68, '=(C5-B5)/B5'],
      [],
      ['汇总', '=SUM(B2:B4)', '=SUM(C2:C4)', '=IFERROR((C7-B7)/B7,"-")'],
    ],
    {
      A1: HEAD,
      B1: HEAD,
      C1: HEAD,
      D1: HEAD,
      B5: PCT,
      C5: PCT,
      D2: PCT,
      D3: PCT,
      D4: PCT,
      D5: PCT,
      D7: PCT,
    },
  );
  const tab2: SheetTab = { ...doc.tabs[0], id: 'tweek', name: '周明细', cells: {}, widths: {}, heights: {}, merges: [], frozen: { r: 0, c: 0 } };
  fill(tab2, [
    ['周', '访问', '注册'],
    ['W44', 3100, 78],
    ['W45', 3620, 91],
    ['W46', 4010, 108],
    ['W47', 4500, 135],
    ['小计', '=SUM(B2:B5)', '=SUM(C2:C5)'],
  ]);
  doc.tabs.push(tab2);
  return doc;
}

export const TEMPLATES: Template[] = [
  { id: 'budget', name: '月度预算', hint: '预算/实际/差额/执行率，含合计与超支统计', build: budget },
  { id: 'tracker', name: '项目跟踪', hint: '任务、进度、逾期判断，双标签页', build: tracker },
  { id: 'kanban', name: '数据看板', hint: '环比增长与周明细联动', build: kanban },
];

export function buildTemplate(id: string): SheetDoc | null {
  const t = TEMPLATES.find((x) => x.id === id);
  return t ? t.build() : null;
}
