// End-to-end API check for the spreadsheet module.
//   node dist/index.js &  node scripts/sheets-api-check.mjs
// Override the target with BASE=http://localhost:3010
const BASE = process.env.BASE ?? 'http://localhost:3010';
const ACCOUNT = process.env.CHECK_USER ?? 'checkuser';
const PASSWORD = process.env.CHECK_PASS ?? 'checkpass123';

let cookie = '';
let pass = 0;
let fail = 0;

function ok(label, cond, extra = '') {
  if (cond) {
    pass++;
    console.log(`  ✓ ${label}`);
  } else {
    fail++;
    console.log(`  ✗ ${label} ${extra}`);
  }
}

async function req(method, path, body, raw = false, form = false) {
  const headers = { ...(cookie ? { cookie } : {}) };
  let payload;
  if (body !== undefined && body !== null) {
    if (form) {
      headers['content-type'] = 'application/x-www-form-urlencoded';
      payload = new URLSearchParams(body).toString();
    } else {
      headers['content-type'] = 'application/json';
      payload = JSON.stringify(body);
    }
  }
  const res = await fetch(BASE + path, { method, headers, body: payload, redirect: 'manual' });
  const setCookie = res.headers.get('set-cookie');
  if (setCookie) cookie = setCookie.split(';')[0];
  if (raw) return res;
  return { status: res.status, data: await res.json().catch(() => null) };
}

async function ensureLogin() {
  // /admin/setup answers 302 even when it declines to create a second account,
  // so confirm the session actually reaches a protected page.
  await req('POST', '/admin/setup', { username: ACCOUNT, password: PASSWORD, password2: PASSWORD }, false, true);
  if (await authed()) return true;
  await req('POST', '/admin/login', { username: ACCOUNT, password: PASSWORD }, false, true);
  return authed();
}

async function authed() {
  const probe = await req('GET', '/app/api/sheets/nope');
  return probe.status !== 302;
}

function cell(doc, a1, tab = 0) {
  return doc.tabs[tab]?.cells[a1];
}

async function main() {
  console.log(`target ${BASE}`);
  ok('login', await ensureLogin());

  // --- template creation computes formulas server-side ---
  const created = await req('POST', '/app/api/sheets', { title: 'API 验收表', template: 'budget' });
  ok('create from template', created.data?.ok === true, JSON.stringify(created.data)?.slice(0, 120));
  const id = created.data.id;
  const tabId = created.data.doc.tabs[0].id;
  const read = async () => (await req('GET', `/app/api/sheets/${id}`)).data.doc;

  let doc = await read();
  ok('SUM computed', cell(doc, 'B7')?.v === 6668, String(cell(doc, 'B7')?.v));
  ok('ratio formula computed', Math.abs(cell(doc, 'E3')?.v - 2140.5 / 1800) < 1e-9, String(cell(doc, 'E3')?.v));
  ok('COUNTIF over range', cell(doc, 'B9')?.v === 2, JSON.stringify(cell(doc, 'B9')));
  ok('MAX cell', cell(doc, 'B10')?.v === 3200, JSON.stringify(cell(doc, 'B10')));
  ok('styles survive', cell(doc, 'A1')?.s?.b === 1);

  // --- ops: edit a cell, dependents must follow ---
  const edited = await req('POST', `/app/api/sheets/${id}/ops`, {
    rev: created.data.rev,
    clientId: 'api-check',
    name: 'API 验收',
    ops: [{ k: 'set', tab: tabId, a1: 'C3', v: 3000 }],
  });
  ok('ops accepted', edited.data?.ok === true, JSON.stringify(edited.data));
  doc = await read();
  ok('dependent SUM updated', cell(doc, 'C7')?.v === 7577, String(cell(doc, 'C7')?.v));
  ok('diff column recalculated', Math.abs(cell(doc, 'D3')?.v - (1800 - 3000)) < 1e-9, String(cell(doc, 'D3')?.v));

  // --- new formulas, including a function that did not exist before ---
  const formula = await req('POST', `/app/api/sheets/${id}/ops`, {
    clientId: 'api-check',
    ops: [
      { k: 'set', tab: tabId, a1: 'H1', v: '最大类目' },
      { k: 'set', tab: tabId, a1: 'H2', f: '=INDEX(A2:A6,MATCH(MAX(C2:C6),C2:C6,0))' },
      { k: 'set', tab: tabId, a1: 'H3', f: '=TEXTJOIN(" / ",TRUE,A2,A3)' },
      { k: 'set', tab: tabId, a1: 'H4', f: '=H1&"-已算"' },
    ],
  });
  ok('formula ops ok', formula.data?.ok === true);
  doc = await read();
  ok('INDEX/MATCH cross-check', cell(doc, 'H2')?.v === '房租', String(cell(doc, 'H2')?.v));
  ok('TEXTJOIN', cell(doc, 'H3')?.v === '房租 / 餐饮', String(cell(doc, 'H3')?.v));
  ok('concat text', cell(doc, 'H4')?.v === '最大类目-已算', String(cell(doc, 'H4')?.v));

  // --- circular reference is contained ---
  const cyc = await req('POST', `/app/api/sheets/${id}/ops`, {
    clientId: 'api-check',
    ops: [
      { k: 'set', tab: tabId, a1: 'J1', f: '=J2+1' },
      { k: 'set', tab: tabId, a1: 'J2', f: '=J1+1' },
    ],
  });
  doc = await read();
  ok('cycle reported, not fatal', cyc.data?.ok === true && cell(doc, 'J1')?.v?.e === '#CYCLE!', JSON.stringify(cell(doc, 'J1')));

  // --- structural: insert a row shifts relative references ---
  const inserted = await req('POST', `/app/api/sheets/${id}/ops`, {
    clientId: 'api-check',
    ops: [{ k: 'row-ins', tab: tabId, at: 1, count: 1 }],
  });
  ok('row insert ok', inserted.data?.ok === true);
  doc = await read();
  ok('formula refs shifted', cell(doc, 'D4')?.f === '=B4-C4', String(cell(doc, 'D4')?.f));
  ok('range grows over inserted row', cell(doc, 'C8')?.f === '=SUM(C2:C7)', String(cell(doc, 'C8')?.f));

  // --- a format-only op over the wire must not erase the formula ---
  await req('POST', `/app/api/sheets/${id}/ops`, {
    clientId: 'api-check',
    ops: [{ k: 'set', tab: tabId, a1: 'M1', f: '=1+1' }],
  });
  await req('POST', `/app/api/sheets/${id}/ops`, {
    clientId: 'api-check',
    ops: [{ k: 'set', tab: tabId, a1: 'M1', s: { fmt: '0.00', b: 1 } }],
  });
  doc = await read();
  ok('format-only op keeps formula', cell(doc, 'M1')?.f === '=1+1', JSON.stringify(cell(doc, 'M1')));
  ok('format-only op keeps value', cell(doc, 'M1')?.v === 2, JSON.stringify(cell(doc, 'M1')));
  await req('POST', `/app/api/sheets/${id}/ops`, {
    clientId: 'api-check',
    ops: [{ k: 'set', tab: tabId, a1: 'M1', v: null }],
  });
  doc = await read();
  ok('null value clears formula too', cell(doc, 'M1')?.f === undefined, JSON.stringify(cell(doc, 'M1')));

  // --- version management ---
  const revs1 = await req('GET', `/app/api/sheets/${id}/revisions`);
  ok('revisions listed', Array.isArray(revs1.data?.revisions) && revs1.data.revisions.length >= 1, JSON.stringify(revs1.data?.revisions?.[0]));

  const snap = await req('POST', `/app/api/sheets/${id}/snapshot`, { label: '验收检查点', clientId: 'api-check' });
  ok('manual snapshot', snap.data?.ok === true);
  const revs2 = await req('GET', `/app/api/sheets/${id}/revisions`);
  const named = revs2.data.revisions.find((r) => r.label === '验收检查点');
  ok('named revision stored', !!named, JSON.stringify(revs2.data.revisions.map((r) => [r.rev, r.label])));

  const before = await read();
  await req('POST', `/app/api/sheets/${id}/ops`, {
    clientId: 'api-check',
    ops: [{ k: 'set', tab: tabId, a1: 'C3', v: 1 }],
  });
  const diff = await req('GET', `/app/api/sheets/${id}/diff?from=${named.rev}`);
  ok('diff finds the change', diff.data?.diff?.cells?.some((c) => c.a1 === 'C3') === true, JSON.stringify(diff.data?.diff?.counts));

  const restored = await req('POST', `/app/api/sheets/${id}/restore`, { rev: named.rev, clientId: 'api-check' });
  ok('restore ok', restored.data?.ok === true, JSON.stringify(restored.data));
  const after = await read();
  ok('value back after restore', after.tabs[0].cells.C3?.v === 3200, String(after.tabs[0].cells.C3?.v));
  ok('restore keeps history', (await req('GET', `/app/api/sheets/${id}/revisions`)).data.revisions.some((r) => r.source === 'restore'));
  void before;

  // --- csv export ---
  const csv = await req('GET', `/app/api/sheets/${id}/export.csv`, null, true);
  const text = await csv.text();
  ok('csv export', csv.status === 200 && text.includes('类目') && text.includes('房租'), text.slice(0, 60));
  const csvF = await (await req('GET', `/app/api/sheets/${id}/export.csv?formulas=1`, null, true)).text();
  ok('csv keeps formulas', csvF.includes('=SUM('), csvF.slice(0, 60));

  // --- realtime channel ---
  const ctrl = new AbortController();
  const stream = await fetch(BASE + `/app/api/sheets/${id}/events?clientId=watcher&name=watcher`, {
    headers: { cookie },
    signal: ctrl.signal,
  });
  const reader = stream.body.getReader();
  const decoder = new TextDecoder();
  let received = '';
  const pump = (async () => {
    const until = Date.now() + 6000;
    while (Date.now() < until) {
      const { value, done } = await reader.read();
      if (done) break;
      received += decoder.decode(value, { stream: true });
      if (received.includes('event: ops')) break;
    }
  })();
  await new Promise((r) => setTimeout(r, 400));
  await req('POST', `/app/api/sheets/${id}/ops`, {
    clientId: 'editor-2',
    name: '第二个人',
    ops: [{ k: 'set', tab: tabId, a1: 'K1', v: '实时到达' }],
  });
  await pump;
  ctrl.abort();
  ok('SSE delivers ops to other viewers', received.includes('event: ops') && received.includes('实时到达'), received.slice(0, 160));
  ok('SSE greets with presence', received.includes('event: hello'));

  // --- input hardening ---
  const junk = await req('POST', `/app/api/sheets/${id}/ops`, {
    clientId: 'api-check',
    ops: [
      { k: 'set', tab: tabId, a1: 'A1', v: 'x'.repeat(50000) },
      { k: 'not-a-real-op' },
      { k: 'row-del', tab: tabId, at: -5, count: 3 },
      { k: 'set', tab: 'no-such-tab', a1: 'ZZZZ99999', v: 'ignored' },
      { k: 'dim', tab: tabId, axis: 'w', at: 0, size: 1e9 },
    ],
  });
  ok('oversized + unknown ops rejected safely', junk.data?.ok === true || junk.status === 413, JSON.stringify(junk.data));
  doc = await read();
  ok('value clamped to 20k', String(doc.tabs[0].cells.A1?.v ?? '').length <= 20000);
  ok('junk ops leave the sheet usable', Object.keys(doc.tabs[0].cells).length > 20, String(Object.keys(doc.tabs[0].cells).length));
  ok('column width clamped', doc.tabs[0].widths['0'] <= 600, JSON.stringify(doc.tabs[0].widths));

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
