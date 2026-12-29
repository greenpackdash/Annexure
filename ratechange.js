/* Rate Change: rate master (old/new + WEF) -> match sales / GRN -> debit & credit notes.
   Matching runs in DuckDB inside the browser. Uses helpers from index.html. */
(() => {
const DUCK = 'https://cdn.jsdelivr.net/npm/@duckdb/duckdb-wasm@1.33.1-dev57.0/+esm';
const PDFJS = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/';

/* column order of the Rates sheet (same as Code.gs) */
const R = {key:0,party:1,item:2,desc:3,po:4,line:5,plant:6,old:7,neu:8,oldWef:9,wef:10,status:11,conf:12,amd:13,hsn:14,gst:15,by:16,on:17};

let sales = new Map(), salesFiles = [], result = null, db = null, sel = new Set();

document.getElementById('p-ratechange').innerHTML = `
<div class="card">
  <h2>1 · Party rate changes (WEF)</h2>
  <div class="sub" style="margin-bottom:12px">Add a rate as <b>Pending</b> while you wait. When the party confirms, tick it and press <b>Mark confirmed</b>. Notes are made only for confirmed rates.</div>
  <form id="rcForm" class="grid">
    <div><label>Party</label><input name="party" required value="Bajaj Auto Ltd."></div>
    <div><label>Item code</label><input name="item" required></div>
    <div><label>Description</label><input name="desc"></div>
    <div><label>PO No. (blank = all)</label><input name="po"></div>
    <div><label>PO line (blank = all)</label><input name="line"></div>
    <div><label>Plant (blank = all)</label><input name="plant"></div>
    <div><label>Old rate</label><input name="old" type="number" step="0.0001" min="0" required></div>
    <div><label>New rate</label><input name="neu" type="number" step="0.0001" min="0" required></div>
    <div><label>Old rate WEF</label><input name="oldWef" type="date"></div>
    <div><label>New rate WEF</label><input name="wef" type="date" required></div>
    <div><label>Status</label><select name="status"><option>Pending</option><option>Confirmed</option></select></div>
    <div><label>Amendment No.</label><input name="amd"></div>
    <div style="align-self:end"><button class="primary">Save rate</button></div>
  </form>
  <div class="toolbar" style="margin-top:16px">
    <button id="rcUpload">⬆ Upload rates (Bajaj PDF or Excel)</button>
    <button id="rcTemplate">Excel template</button>
    <input type="file" id="rcFile" accept=".pdf,.xlsx,.xls,.csv" class="hide">
    <div class="spacer"></div>
    <input id="rcQ" placeholder="Search item, PO, amendment…">
    <select id="rcStatus"><option value="">All</option><option>Pending</option><option>Confirmed</option></select>
    <input type="date" id="rcConfDate" title="Confirmation date">
    <button class="primary" id="rcConfirm">Mark confirmed (0)</button>
    <button class="danger" id="rcDelete">Delete (0)</button>
  </div>
  <div class="msg" id="rcMsg"></div>
  <div class="scroll" id="rcTable" style="max-height:40vh"></div>
</div>

<div class="card">
  <h2>2 · Sales register / GRN files</h2>
  <div class="sub" style="margin-bottom:12px">Choose one or many files together: GRN / payment history (.xls) and, if you have it, the sales register. These files stay in your browser.</div>
  <div class="toolbar"><button id="slUpload">⬆ Choose files</button><button id="slClear">Clear</button><input type="file" id="slFile" multiple accept=".xlsx,.xls,.xlsm,.csv" class="hide"></div>
  <div class="msg" id="slMsg"></div>
</div>

<div class="card">
  <h2>3 · Calculate and create notes</h2>
  <div class="range">
    <div><label>New rate applies by</label><select id="clBasis"><option value="grn">GRN date</option><option value="inv">Invoice date</option></select></div>
    <div><label>Note date</label><input type="date" id="clDate"></div>
    <div><label>Last debit note no. used</label><input type="number" min="0" id="clLastDn"></div>
    <div><label>Last credit note no. used</label><input type="number" min="0" id="clLastCn"></div>
    <button class="primary" id="clRun">Calculate</button>
  </div>
  <div class="msg" id="clMsg"></div>
  <div id="clOut" class="hide">
    <div class="stats" id="clStats" style="margin-top:14px"></div>
    <div class="toolbar"><button id="clXlsx">⬇ Download working (Excel) for party</button><div class="spacer"></div><button class="primary" id="clCreate">Create notes</button></div>
    <div class="scroll" id="clTable"></div>
  </div>
</div>`;

/* ---------- small helpers ---------- */
const code = v => String(v ?? '').trim().replace(/\.0+$/, '').replace(/^0+(?=\d)/, '');
const nk = v => key(v);
const today = () => iso(new Date());
const filled = v => v !== '' && v !== null && v !== undefined;

/* ---------- rate list ---------- */
const shownRates = () => {
  const q = $('rcQ').value.trim().toLowerCase(), s = $('rcStatus').value;
  return rates.filter(r => (!s || r[R.status] === s) && (!q || r.join(' ').toLowerCase().includes(q)));
};
window.renderRates = function () {
  const list = shownRates(), top = list.slice(0, 300);
  $('rcTable').innerHTML = rates.length
    ? table(['<input type="checkbox" id="rcAll">','Party','Item','PO / Line','Plant','Old rate','New rate','Diff.','New WEF','Status','Confirmed on','Amd.'],
        top.map(r => [`<input type="checkbox" class="rcPick" value="${esc(r[R.key])}" ${sel.has(r[R.key]) ? 'checked' : ''}>`, esc(r[R.party]), esc(r[R.item]),
          esc((r[R.po] || 'all') + (r[R.line] ? ' / ' + r[R.line] : '')), esc(r[R.plant] || 'all'), rate(r[R.old]), rate(r[R.neu]), rate(N(r[R.neu]) - N(r[R.old])), dmy(r[R.wef]),
          `<span class="${r[R.status] === 'Confirmed' ? 'ok' : 'warn'}">${esc(r[R.status])}</span>`, dmy(r[R.conf]), esc(r[R.amd])]), [5,6,7])
      + (list.length > top.length ? `<div class="sub" style="padding:8px">Showing 300 of ${list.length}. The top tick box selects all ${list.length}.</div>` : '')
    : '<div class="empty">No rate changes yet.</div>';
  if ($('rcAll')) $('rcAll').checked = list.length > 0 && list.every(r => sel.has(r[R.key]));
  $('rcConfirm').textContent = `Mark confirmed (${sel.size})`;
  $('rcDelete').textContent = `Delete (${sel.size})`;
  $('rcConfirm').disabled = $('rcDelete').disabled = !sel.size;
  $('rcDelete').classList.toggle('hide', session.role !== 'admin');
  if (!$('clDate').value) $('clDate').value = today();
  if (!$('rcConfDate').value) $('rcConfDate').value = today();
  $('clLastDn').value = settings.lastDn || 0; $('clLastCn').value = settings.lastCn || 0;
};
$('rcQ').oninput = $('rcStatus').onchange = () => renderRates();
$('rcTable').onclick = e => {
  const t = e.target;
  if (t.id === 'rcAll') shownRates().forEach(r => t.checked ? sel.add(r[R.key]) : sel.delete(r[R.key]));
  else if (t.classList.contains('rcPick')) t.checked ? sel.add(t.value) : sel.delete(t.value);
  else return;
  renderRates();
};
const reload = async () => { await load(); result = null; $('clOut').classList.add('hide'); renderRates(); };

async function saveRates(list) {
  for (let i = 0; i < list.length; i += 1000) {
    say('rcMsg', `Saving ${Math.min(i + 1000, list.length)} of ${list.length}…`);
    await api('saveRates', {rows: list.slice(i, i + 1000)});
  }
  await reload();
}
const rateRow = o => ['', o.party, code(o.item), o.desc || '', code(o.po), code(o.line), String(o.plant || '').trim().toUpperCase(), +o.old || 0, +o.neu,
  o.oldWef || '', o.wef, o.status || 'Pending', o.status === 'Confirmed' ? (o.conf || today()) : '', o.amd || '', o.hsn || '', filled(o.gst) ? o.gst : '', '', ''];

$('rcForm').onsubmit = async e => {
  e.preventDefault();
  try { await saveRates([rateRow(Object.fromEntries(new FormData(e.target)))]); say('rcMsg', 'Rate saved.', 'ok'); ['item','desc','po','line','old','neu'].forEach(n => e.target[n].value = ''); }
  catch (err) { say('rcMsg', err.message, 'err'); }
};
$('rcConfirm').onclick = async () => {
  const on = $('rcConfDate').value || today();
  const list = rates.filter(r => sel.has(r[R.key])).map(r => { const c = [...r]; c[R.status] = 'Confirmed'; c[R.conf] = on; return c; });
  try { await saveRates(list); sel.clear(); renderRates(); say('rcMsg', `${list.length} rate(s) confirmed on ${dmy(on)}.`, 'ok'); }
  catch (e) { say('rcMsg', e.message, 'err'); }
};
$('rcDelete').onclick = async () => {
  if (!confirm(`Delete ${sel.size} rate(s)? Notes already created are not affected.`)) return;
  try { await api('deleteRates', {keys: [...sel]}); sel.clear(); await reload(); say('rcMsg', 'Deleted.', 'ok'); }
  catch (e) { say('rcMsg', e.message, 'err'); }
};

/* ---------- rate upload ---------- */
const RATE_ALIAS = {
  party:['party','partyname','customer','customername'], item:['itemcode','materialcode','material','materialno','item'],
  desc:['description','itemname','materialdescription'], po:['pono','ponumber'], line:['lineitem','poitem','lineno','poline'], plant:['plant','plantcode'],
  old:['oldrate','currrate','currentrate'], neu:['newrate','revisedrate'], oldWef:['oldratewef','oldwef','ceffdt'],
  wef:['newratewef','newwef','wef','neffdt','effectivedate'], status:['status'], conf:['confirmedon'], amd:['amendmentno','amdno','poamdno'], hsn:['hsncode','hsn'], gst:['gstpct','gstrate']
};
async function ratesFromExcel(file) {
  const wb = XLSX.read(await file.arrayBuffer(), {type:'array'}), out = [];
  wb.SheetNames.forEach(name => {
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[name], {header:1, raw:true, defval:''});
    let hi = -1, m;
    for (let i = 0; i < Math.min(30, rows.length) && hi < 0; i++) {
      m = {};
      Array.from(rows[i], nk).forEach((k, c) => { for (const f in RATE_ALIAS) if (RATE_ALIAS[f].includes(k)) m[f] ??= c; });
      if (['item','neu','wef'].every(f => f in m)) hi = i;
    }
    if (hi < 0) return;
    rows.slice(hi + 1).forEach(r => {
      const g = f => f in m ? r[m[f]] : '';
      if (!text(g('item')) || num(g('neu')) === '' || !text(g('wef'))) return;
      out.push(rateRow({party:text(g('party')) || $('rcForm').party.value, item:g('item'), desc:text(g('desc')), po:g('po'), line:g('line'), plant:g('plant'),
        old:num(g('old')), neu:num(g('neu')), oldWef:date(g('oldWef')), wef:date(g('wef')), status:/^confirm/i.test(text(g('status'))) ? 'Confirmed' : 'Pending',
        conf:date(g('conf')), amd:text(g('amd')), hsn:text(g('hsn')), gst:num(g('gst'))}));
    });
  });
  return out;
}
async function ratesFromPdf(file) {
  const pdf = await import(PDFJS + 'pdf.min.mjs');
  const src = await (await fetch(PDFJS + 'pdf.worker.min.mjs')).text();
  pdf.GlobalWorkerOptions.workerSrc = URL.createObjectURL(new Blob([src], {type:'text/javascript'}));
  const doc = await pdf.getDocument({data: new Uint8Array(await file.arrayBuffer())}).promise;
  const lines = [];
  for (let p = 1; p <= doc.numPages; p++) {
    say('rcMsg', `Reading PDF page ${p} of ${doc.numPages}…`);
    const items = (await (await doc.getPage(p)).getTextContent()).items.filter(i => i.str.trim());
    const rows = [];
    items.sort((a, b) => b.transform[5] - a.transform[5] || a.transform[4] - b.transform[4]).forEach(i => {
      const last = rows.at(-1);
      if (last && Math.abs(last.y - i.transform[5]) < 2.5) last.items.push(i); else rows.push({y:i.transform[5], items:[i]});
    });
    rows.forEach(r => lines.push(r.items.sort((a, b) => a.transform[4] - b.transform[4]).map(i => i.str.trim()).join(' ')));
  }
  const all = lines.join('\n'), amd = (all.match(/Amendment No:\s*(\d+)/) || [])[1] || '';
  const re = /^\s*\d+\s+(\d{10})\s*(\d{5})\s*(\d{8})\s+(.*?)\s+([A-Z]{2}\d\d)\s+[A-Z]{2}\s+INR\s*(\d\d\.\d\d\.\d{4})\s*(\d\d\.\d\d\.\d{4})\s+\S\s+([\d,.]+)\s+([\d,.]+)\s*$/;
  const party = $('rcForm').party.value, out = [];
  let looks = 0;
  lines.forEach(l => {
    if (/^\s*\d+\s+\d{10}/.test(l)) looks++;
    const m = l.match(re); if (!m) return;
    out.push(rateRow({party, po:m[1], line:m[2], item:m[3], desc:m[4], plant:m[5], oldWef:date(m[6]), wef:date(m[7]), old:num(m[8]), neu:num(m[9]), amd, status:'Pending'}));
  });
  if (looks > out.length) throw new Error(`Only ${out.length} of ${looks} PDF rows could be read, so nothing was saved. Use the Excel template for this file.`);
  return out;
}
$('rcUpload').onclick = () => $('rcFile').click();
$('rcFile').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try {
    say('rcMsg', 'Reading ' + f.name + '…');
    const list = /\.pdf$/i.test(f.name) ? await ratesFromPdf(f) : await ratesFromExcel(f);
    if (!list.length) throw new Error('No rates found. Excel needs headings: Item code, New Rate, New WEF.');
    const up = list.filter(r => r[R.neu] > r[R.old]).length, down = list.filter(r => r[R.neu] < r[R.old]).length;
    if (!confirm(`${list.length} rates found (${up} increased, ${down} reduced).\nSave them?`)) return say('rcMsg', 'Not saved.');
    await saveRates(list); say('rcMsg', `${list.length} rates saved. Tick them and press "Mark confirmed" once the party confirms.`, 'ok');
  } catch (err) { say('rcMsg', err.message, 'err'); }
};
$('rcTemplate').onclick = () => {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Party','Item code','Description','PO No.','Line Item','Plant','Old Rate','New Rate','Old WEF','New WEF','Status','Confirmed On','Amendment No','HSN Code','GST %']]), 'Rates');
  XLSX.writeFile(wb, 'Rate_Change_Template.xlsx');
};

/* ---------- sales / GRN files ---------- */
const SALE_ALIAS = {
  inv:['vendorinvno','invno','invoiceno'], invDate:['invoicedate','invdate','date'], po:['pono'], line:['poitem','lineno','lineitem'], plant:['plantcode','plant'],
  item:['materialno','itemcode'], desc:['itemname','description'], unit:['unit','uom'], grn:['grnno','grno'], grnDate:['grndt','grdate','grndate'],
  qty:['quantity','deliveredqty'], passQty:['passedqty'], rate:['billedbasicrate','rate','invrate'], passRate:['ivrate'], invAmt:['invamt'],
  total:['total'], cgst:['cgst'], sgst:['sgst'], igst:['igst']
};
function readSales(wb) {
  let count = 0; const d1904 = !!wb.Workbook?.WBProps?.date1904;
  for (const name of wb.SheetNames) {
    if (/working|summ|^dn|^cn|short pass/i.test(name)) continue;
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[name], {header:1, raw:true, defval:''});
    let hi = -1, m;
    for (let i = 0; i < Math.min(30, rows.length) && hi < 0; i++) {
      m = {};
      Array.from(rows[i], nk).forEach((k, c) => { for (const f in SALE_ALIAS) if (SALE_ALIAS[f].includes(k)) m[f] ??= c; });
      if (['inv','item','qty','rate','po'].every(f => f in m)) hi = i;
    }
    if (hi < 0) continue;
    const isGrn = 'passRate' in m || 'invAmt' in m;
    for (const r of rows.slice(hi + 1)) {
      const g = f => f in m ? r[m[f]] : '';
      const inv = code(g('inv')), item = code(g('item'));
      if (!inv || !item || num(g('qty')) === '') continue;
      const q = N(num(g('passQty'))) > 0 ? N(num(g('passQty'))) : N(num(g('qty')));
      const billed = N(num(g('rate')));
      let gst = '', igst = 0;
      const basic = N(num(g('total'))), tax = N(num(g('cgst'))) + N(num(g('sgst'))), it = N(num(g('igst')));
      if (basic > 0 && tax + it > 0) { gst = (tax + it) / basic * 100; igst = it > 0 ? 1 : 0; }
      else { const dq = N(num(g('qty'))), amt = N(num(g('invAmt'))); if (amt > 0 && dq > 0 && billed > 0) gst = (amt / (dq * billed) - 1) * 100; }
      if (gst !== '') { const snap = [0,5,12,18,28].find(s => Math.abs(s - gst) < 1); gst = snap === undefined ? '' : snap; }
      const rec = {inv, item, po:code(g('po')), line:code(g('line')), plant:text(g('plant')).toUpperCase(), desc:text(g('desc')), unit:text(g('unit')),
        invDate:date(g('invDate'), d1904), grn:code(g('grn')), grnDate:filled(g('grnDate')) ? date(g('grnDate'), d1904) : '', qty:q, rate:billed,
        passRate:N(num(g('passRate'))), gst, igst, isGrn};
      /* the same invoice line in two files is merged: GRN file gives passed rate, sales register gives GST */
      const k = [inv, item, rec.po, rec.line].join('|'), old = sales.get(k);
      if (old) {
        const [a, b] = isGrn ? [rec, old] : [old, rec];
        const o = {...b, ...Object.fromEntries(Object.entries(a).filter(([, v]) => filled(v)))};
        if (b.gst !== '' && !b.isGrn) { o.gst = b.gst; o.igst = b.igst; o.desc = b.desc || o.desc; }
        o.rate = a.rate || b.rate; o.passRate = a.passRate || b.passRate;
        sales.set(k, o);
      } else sales.set(k, rec);
      count++;
    }
  }
  return count;
}
$('slUpload').onclick = () => $('slFile').click();
$('slFile').onchange = async e => {
  const files = [...e.target.files]; e.target.value = '';
  for (const f of files) {
    say('slMsg', salesFiles.concat('Reading ' + f.name + '…').join('\n'));
    await new Promise(r => setTimeout(r, 30));
    try {
      const n = readSales(XLSX.read(await f.arrayBuffer(), {type:'array'}));
      salesFiles.push(n ? `✔ ${f.name}: ${qty(n)} rows` : `✖ ${f.name}: no invoice table found`);
    } catch (err) { salesFiles.push(`✖ ${f.name}: ${err.message}`); }
  }
  result = null; $('clOut').classList.add('hide');
  say('slMsg', salesFiles.join('\n') + `\n${qty(sales.size)} invoice lines loaded.`, 'ok');
};
$('slClear').onclick = () => { sales = new Map(); salesFiles = []; result = null; $('clOut').classList.add('hide'); say('slMsg'); };

/* ---------- DuckDB ---------- */
async function duck() {
  if (db) return db;
  const d = await import(DUCK);
  const b = await d.selectBundle(d.getJsDelivrBundles());
  const url = URL.createObjectURL(new Blob([`importScripts("${b.mainWorker}");`], {type:'text/javascript'}));
  const inst = new d.AsyncDuckDB(new d.VoidLogger(), new Worker(url));
  await inst.instantiate(b.mainModule, b.pthreadWorker);
  URL.revokeObjectURL(url);
  return db = {inst, con: await inst.connect()};
}
async function fill(name, cols, rows) {
  const {inst, con} = await duck();
  const cell = v => '"' + String(v ?? '').replace(/"/g, '""').replace(/[\r\n]+/g, ' ') + '"';
  await inst.registerFileText(name + '.csv', [Object.keys(cols).join(','), ...rows.map(r => r.map(cell).join(','))].join('\n') + '\n');
  const spec = Object.entries(cols).map(([c]) => `'${c}':'VARCHAR'`).join(',');
  const typed = Object.entries(cols).map(([c, t]) => t === 'VARCHAR' ? `coalesce(${c},'') AS ${c}` : `try_cast(nullif(${c},'') AS ${t}) AS ${c}`).join(',');
  await con.query(`CREATE OR REPLACE TABLE ${name} AS SELECT ${typed} FROM read_csv('${name}.csv', header=true, auto_detect=false, delim=',', quote='"', escape='"', columns={${spec}})`);
}
const query = async sql => (await (await duck()).con.query(sql)).toArray().map(r => r.toJSON());

const V = 'VARCHAR', M = 'DECIMAL(18,4)';
const sqlFor = (status, basis) => `
WITH s AS (SELECT *, ${basis === 'grn' ? "coalesce(nullif(grndate,''), invdate)" : 'invdate'} AS basis FROM sales),
pick AS (
  SELECT s.*, r.neu, r.amd, r.hsn AS rhsn, r.gstr, r.rdesc,
    row_number() OVER (PARTITION BY s.id ORDER BY
      (r.po<>'')::INT + (r.line<>'')::INT + (r.plant<>'')::INT DESC, r.wef DESC, r.conf DESC, r.seq DESC) AS n
  FROM s JOIN rates r ON r.item = s.item AND r.status = '${status}'
    AND (r.po='' OR r.po=s.po) AND (r.line='' OR r.line=s.line) AND (r.plant='' OR r.plant=s.plant)
    AND s.basis >= r.wef),
led AS (SELECT inv, item, po, line, arg_max(neu, seq) AS noted FROM ledger GROUP BY ALL)
SELECT p.id::INT AS id, p.neu::DOUBLE AS neu, p.amd, p.rhsn, p.gstr::DOUBLE AS gstr, p.rdesc,
  (CASE WHEN l.noted IS NOT NULL THEN l.noted
        WHEN p.passrate > 0 AND p.passrate <> p.rate AND p.passrate <> p.neu THEN p.passrate
        ELSE p.rate END)::DOUBLE AS base,
  (l.noted IS NOT NULL) AS noted
FROM pick p LEFT JOIN led l ON l.inv=p.inv AND l.item=p.item AND l.po=p.po AND l.line=p.line
WHERE p.n = 1 ORDER BY p.id`;

/* rates already charged by earlier debit / credit notes */
function ledgerRows() {
  const out = [];
  [...notes.values()].sort((a, b) => String(a[S.date]).localeCompare(String(b[S.date])) || byDn(a[0], b[0])).forEach((h, seq) => {
    if (!filled(h[S.newRate])) return;
    (linesBy.get(String(h[0])) || []).forEach(l => out.push([code(l[D.inv]), code(h[S.item]), code(h[S.po]), code(h[S.line]), h[S.newRate], seq]));
  });
  return out;
}

const r2 = v => Math.round((v + Number.EPSILON) * 100) / 100;
async function calculate() {
  if (!sales.size) throw new Error('Choose your sales / GRN files first (step 2).');
  if (!rates.length) throw new Error('Add the rate changes first (step 1).');
  const list = [...sales.values()];
  say('clMsg', 'Starting DuckDB…'); await duck();
  say('clMsg', 'Matching invoices with rates…');
  await fill('sales', {id:'INTEGER',inv:V,grn:V,item:V,po:V,line:V,plant:V,invdate:V,grndate:V,rate:M,passrate:M},
    list.map((s, i) => [i, s.inv, s.grn, s.item, s.po, s.line, s.plant, s.invDate, s.grnDate, s.rate, s.passRate]));
  await fill('rates', {item:V,po:V,line:V,plant:V,neu:M,wef:V,status:V,conf:V,amd:V,hsn:V,gstr:M,rdesc:V,seq:'INTEGER'},
    rates.map((r, i) => [code(r[R.item]), code(r[R.po]), code(r[R.line]), r[R.plant], r[R.neu], r[R.wef], r[R.status], r[R.conf], r[R.amd], r[R.hsn], r[R.gst], r[R.desc], i]));
  await fill('ledger', {inv:V,item:V,po:V,line:V,neu:M,seq:'INTEGER'}, ledgerRows());
  const basis = $('clBasis').value;
  const confirmed = await query(sqlFor('Confirmed', basis)), pend = await query(sqlFor('Pending', basis));

  const lines = [], groups = new Map(), skip = {done:0, grn:0, gst:0, rate:0};
  for (const m of confirmed) {
    const s = list[m.id], diff = Math.round((m.neu - m.base) * 1e4) / 1e4;
    if (!diff) { skip.done++; continue; }
    const gst = s.gst !== '' ? s.gst : m.gstr;
    const why = !s.grn ? 'grn' : !(m.base > 0) ? 'rate' : (gst === null || gst === '') ? 'gst' : '';
    if (why) { skip[why]++; lines.push({...s, neu:m.neu, base:m.base, diff, held:why}); continue; }
    const basic = r2(s.qty * Math.abs(diff)), half = s.igst ? 0 : r2(basic * gst / 200), ig = s.igst ? r2(basic * gst / 100) : 0;
    const l = {...s, neu:m.neu, base:m.base, diff, gst, basic, cgst:half, sgst:half, ig, total:r2(basic + 2 * half + ig), type:diff > 0 ? 'DN' : 'CN', held:''};
    lines.push(l);
    const gk = [l.type, l.item, l.po, l.line, l.plant, l.base, l.neu, gst].join('|');
    if (!groups.has(gk)) groups.set(gk, {type:l.type, item:l.item, desc:s.desc || m.rdesc, unit:s.unit || 'Nos', po:l.po, line:l.line, plant:l.plant, base:l.base, neu:l.neu, gst, hsn:m.rhsn || settings.hsn || '48191010', amd:m.amd, lines:[]});
    const g = groups.get(gk); g.lines.push(l); g.desc ||= s.desc;
  }
  let waiting = 0, waitN = 0;
  for (const m of pend) {
    const s = list[m.id], diff = m.neu - m.base; if (!diff) continue;
    const gst = s.gst !== '' ? s.gst : N(m.gstr);
    waiting += s.qty * diff * (1 + N(gst) / 100); waitN++;
  }
  return {lines, groups:[...groups.values()].sort((a, b) => a.type.localeCompare(b.type) * -1 || a.item.localeCompare(b.item)), skip, waiting, waitN};
}

const tot = (arr, f) => r2(arr.reduce((t, x) => t + N(x[f]), 0));
function show() {
  const {groups, lines, skip, waiting, waitN} = result;
  const side = t => groups.filter(g => g.type === t), amt = t => tot(side(t).flatMap(g => g.lines), 'total');
  $('clStats').innerHTML = stat('₹ ' + money(amt('DN')), 'Debit (party pays us)', `${side('DN').length} notes`)
    + stat('₹ ' + money(amt('CN')), 'Credit (we give party)', `${side('CN').length} notes`)
    + stat('₹ ' + money(waiting), 'Waiting for confirmation', `${qty(waitN)} invoice lines, net`)
    + stat(qty(skip.done), 'Already at new rate', 'no note needed')
    + stat(qty(skip.grn + skip.gst + skip.rate), 'Held back', `no GRN ${skip.grn} · no GST % ${skip.gst} · no rate ${skip.rate}`);
  $('clTable').innerHTML = groups.length
    ? table(['Type','Item','Description','PO / Line','Plant','Invoices','Qty','Old','New','Basic','Total'],
        groups.slice(0, 500).map(g => [g.type === 'DN' ? '<span class="ok">Debit</span>' : '<span class="warn">Credit</span>', esc(g.item), esc(g.desc), esc(g.po + ' / ' + g.line), esc(g.plant),
          g.lines.length, qty(tot(g.lines, 'qty')), rate(g.base), rate(g.neu), money(tot(g.lines, 'basic')), money(tot(g.lines, 'total'))]), [5,6,7,8,9,10])
      + (groups.length > 500 ? `<div class="sub" style="padding:8px">Showing 500 of ${groups.length}. All are created and downloaded.</div>` : '')
    : '<div class="empty">Nothing new to debit or credit.</div>';
  $('clCreate').disabled = !groups.length || session.role === 'viewer';
  $('clCreate').textContent = `Create ${groups.length} notes`;
  $('clOut').classList.remove('hide');
}
$('clRun').onclick = async () => {
  $('clRun').disabled = true; $('clOut').classList.add('hide');
  try { await load(); result = await calculate(); show(); say('clMsg'); }
  catch (e) { say('clMsg', e.message, 'err'); }
  $('clRun').disabled = false;
};
$('clBasis').onchange = () => { result = null; $('clOut').classList.add('hide'); };

$('clXlsx').onclick = () => {
  const head = ['Type','Inv. No.','Inv. Date','GRN No.','GRN Date','PO No.','Line','Plant','Item code','Description','Qty','Old Rate','New Rate','Diff.','Basic','CGST','SGST','IGST','Total','Remark'];
  const why = {grn:'GRN pending', gst:'GST % not found', rate:'Billed rate missing'};
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([head, ...result.lines.map(l => [l.diff > 0 ? 'Debit' : 'Credit', +l.inv || l.inv, dmy(l.invDate), l.grn, dmy(l.grnDate), l.po, l.line, l.plant, l.item, l.desc,
    l.qty, l.base, l.neu, l.diff, l.basic ?? '', l.cgst ?? '', l.sgst ?? '', l.ig ?? '', l.total ?? '', why[l.held] || ''])]), 'Working');
  XLSX.writeFile(wb, 'Rate_Difference_Working_' + today() + '.xlsx');
};

$('clCreate').onclick = async () => {
  const day = $('clDate').value, lastDn = N($('clLastDn').value), lastCn = N($('clLastCn').value);
  if (!day) return say('clMsg', 'Choose the note date.', 'err');
  if (!confirm(`Create ${result.groups.length} notes dated ${dmy(day)}?\nDebit numbers start after ${lastDn}, credit after ${lastCn} (or after the highest number already saved).`)) return;
  $('clCreate').disabled = true;
  const batches = [[]]; let size = 0;
  result.groups.forEach(g => {
    if (size && size + g.lines.length > 1500) { batches.push([]); size = 0; }
    size += g.lines.length;
    batches.at(-1).push({type:g.type,
      summary:['', day, g.item, g.desc, 0, g.unit, g.base, g.neu, r2(Math.abs(g.neu - g.base) * 1e2) / 1e2, 0, 0, 0, 0, g.gst, g.po, g.line, g.hsn, g.plant, ''],
      lines:g.lines.map(l => ['', day, l.inv, l.invDate, l.grn, l.qty, +Math.abs(l.diff).toFixed(4), l.basic, l.cgst, l.sgst, l.ig, l.total])});
  });
  let made = 0;
  try {
    for (let i = 0; i < batches.length; i++) {
      say('clMsg', `Saving part ${i + 1} of ${batches.length}… keep this page open`);
      made += (await api('createNotes', {date:day, lastDn, lastCn, notes:batches[i]})).created;
    }
    await load(); result = null; $('clOut').classList.add('hide'); renderRates();
    say('clMsg', `✔ ${made} notes created. Open "Debit Notes" to print the annexures.`, 'ok');
  } catch (e) { say('clMsg', `${e.message}\n${made} notes were saved. Press Calculate again: saved invoices are not repeated.`, 'err'); }
};
})();
