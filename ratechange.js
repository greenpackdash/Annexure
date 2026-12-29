/* Rate Change: rate master (old/new + WEF) -> match sales / GRN -> debit & credit notes.
   Matching runs in DuckDB inside the browser. Uses helpers from index.html. */
(() => {
const DUCK = 'https://cdn.jsdelivr.net/npm/@duckdb/duckdb-wasm@1.33.1-dev57.0/+esm';
const PDFJS = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/';

/* column order of the Rates sheet (same as Code.gs) */
const R = {key:0,party:1,item:2,desc:3,po:4,line:5,plant:6,old:7,neu:8,oldWef:9,wef:10,status:11,conf:12,amd:13,hsn:14,gst:15,by:16,on:17};

let sales = new Map(), salesFiles = [], result = null, db = null, sel = new Set();

document.getElementById('p-ratechange').innerHTML = `
<style>
  #p-ratechange .steps{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px}
  #p-ratechange .steps button{flex:1;min-width:150px;padding:14px;font-size:15px;text-align:left}
  #p-ratechange .steps button.on{outline:2px solid #16a34a;font-weight:700}
  #p-ratechange h2{font-size:21px;margin-bottom:6px}
  #p-ratechange .big{font-size:16px;padding:13px 22px}
  #p-ratechange .eg{border-left:4px solid #16a34a;padding:10px 14px;margin:12px 0 18px;line-height:1.7}
  #p-ratechange details{margin:12px 0}#p-ratechange summary{cursor:pointer;padding:6px 0}
  #p-ratechange .res{border:1px solid rgba(128,128,128,.3);border-radius:10px;padding:10px 14px;margin:8px 0;line-height:1.7}
  #p-ratechange .res summary{font-size:15px}
  #p-ratechange .nav2{display:flex;justify-content:space-between;margin-top:18px}
</style>
<div class="steps">
  <button data-step="1">① New rate<br><small>What did the party change?</small></button>
  <button data-step="2">② Your bills<br><small>Upload GRN / sales files</small></button>
  <button data-step="3">③ Party confirmed?<br><small>Yes or not yet</small></button>
  <button data-step="4">④ Result<br><small>Debit / credit and annexure</small></button>
</div>

<div class="card wz" data-s="1">
  <h2>What rate did the party change?</h2>
  <div class="eg"><b>Example:</b> you billed 1,000 boxes at ₹10. Later the party changes the rate from 1 April.<br>
    New rate ₹12 → party pays you 1,000 × ₹2 = ₹2,000 + GST (<b>Debit note</b>)<br>
    New rate ₹9 → you give back 1,000 × ₹1 = ₹1,000 + GST (<b>Credit note</b>)</div>
  <div class="toolbar">
    <button class="primary big" id="rcUpload">⬆ Upload party's PDF or Excel</button>
    <button id="rcTemplate">Get blank Excel</button>
    <input type="file" id="rcFile" accept=".pdf,.xlsx,.xls,.csv" class="hide">
  </div>
  <div class="sub" style="margin:14px 0 8px">Or type one item:</div>
  <form id="rcForm">
    <div class="grid">
      <div><label>Item code</label><input name="item" required></div>
      <div><label>Old rate ₹</label><input name="old" type="number" step="0.0001" min="0" required></div>
      <div><label>New rate ₹</label><input name="neu" type="number" step="0.0001" min="0" required></div>
      <div><label>New rate starts from</label><input name="wef" type="date" required></div>
    </div>
    <details><summary>More details (not compulsory)</summary><div class="grid">
      <div><label>Party</label><input name="party" required value="Bajaj Auto Ltd."></div>
      <div><label>Item name</label><input name="desc"></div>
      <div><label>PO No.</label><input name="po" placeholder="all"></div>
      <div><label>PO line</label><input name="line" placeholder="all"></div>
      <div><label>Plant</label><input name="plant" placeholder="all"></div>
      <div><label>Old rate started from</label><input name="oldWef" type="date"></div>
      <div><label>Amendment No.</label><input name="amd"></div>
    </div></details>
    <button class="primary" style="margin-top:8px">+ Add this rate</button>
  </form>
  <div class="msg" id="rcMsg"></div>
  <div class="toolbar" style="margin-top:12px">
    <input id="rcQ" placeholder="Search item or PO…">
    <select id="rcStatus"><option value="">All</option><option value="Pending">Waiting</option><option value="Confirmed">Confirmed</option></select>
    <button class="danger" id="rcDelete">Delete (0)</button>
  </div>
  <div class="scroll" id="rcTable" style="max-height:40vh"></div>
  <div class="nav2"><span></span><button class="primary big" data-step="2">Next →</button></div>
</div>

<div class="card wz hide" data-s="2">
  <h2>Upload your bills</h2>
  <div class="sub" style="margin-bottom:14px">Choose the GRN files (.xls) from the party, and your sales file if you have it. You can select many together.</div>
  <div class="toolbar"><button class="primary big" id="slUpload">⬆ Choose files</button><button id="slClear">Remove all</button><input type="file" id="slFile" multiple accept=".xlsx,.xls,.xlsm,.csv" class="hide"></div>
  <div class="msg" id="slMsg"></div>
  <div class="nav2"><button data-step="1">← Back</button><button class="primary big" data-step="3">Next →</button></div>
</div>

<div class="card wz hide" data-s="3">
  <h2>Has the party confirmed the new rate?</h2>
  <div class="sub" id="rcWaiting" style="margin-bottom:14px"></div>
  <div style="max-width:260px"><label>Confirmed on</label><input type="date" id="rcConfDate"></div>
  <div class="toolbar" style="margin-top:14px">
    <button class="primary big" id="rcConfirm">✔ Yes, confirmed</button>
    <button class="big" data-step="4">Not yet, just show the amount</button>
  </div>
  <div class="msg" id="rcMsg3"></div>
  <div class="nav2"><button data-step="2">← Back</button><span></span></div>
</div>

<div class="card wz hide" data-s="4">
  <h2>Result</h2>
  <details><summary>Change note date or note numbers</summary><div class="range">
    <div><label>New rate counts from</label><select id="clBasis"><option value="grn">GRN date</option><option value="inv">Invoice date</option></select></div>
    <div><label>Note date</label><input type="date" id="clDate"></div>
    <div><label>Last debit note no.</label><input type="number" min="0" id="clLastDn"></div>
    <div><label>Last credit note no.</label><input type="number" min="0" id="clLastCn"></div>
  </div></details>
  <button id="clRun">↻ Calculate again</button>
  <div class="msg" id="clMsg"></div>
  <button class="primary big hide" id="clOpen">Open notes and print annexure →</button>
  <div id="clOut" class="hide">
    <div class="stats" id="clStats" style="margin-top:14px"></div>
    <div id="clTable"></div>
    <div class="toolbar" style="margin-top:14px"><button class="big" id="clXlsx">⬇ Excel to send to party</button><div class="spacer"></div><button class="primary big" id="clCreate">Create notes</button></div>
  </div>
  <div class="nav2"><button data-step="3">← Back</button><span></span></div>
</div>`;

function step(n) {
  document.querySelectorAll('#p-ratechange .wz').forEach(c => c.classList.toggle('hide', c.dataset.s !== String(n)));
  document.querySelectorAll('#p-ratechange .steps button').forEach(b => b.classList.toggle('on', b.dataset.step === String(n)));
  if (String(n) === '4') $('clRun').click();
}
document.querySelectorAll('#p-ratechange [data-step]').forEach(b => b.onclick = () => step(b.dataset.step));
$('clOpen').onclick = () => go('notes');
step(1);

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
    ? table(['<input type="checkbox" id="rcAll">','Item','Old rate → New rate','From date','Status'],
        top.map(r => [`<input type="checkbox" class="rcPick" value="${esc(r[R.key])}" ${sel.has(r[R.key]) ? 'checked' : ''}>`,
          esc(r[R.item]) + `<br><small>${esc([r[R.desc], r[R.po] && 'PO ' + r[R.po], r[R.plant]].filter(Boolean).join(' · '))}</small>`,
          `₹${rate(r[R.old])} → <b>₹${rate(r[R.neu])}</b> ${N(r[R.neu]) >= N(r[R.old]) ? '▲' : '▼'}`, dmy(r[R.wef]),
          r[R.status] === 'Confirmed' ? `<span class="ok">Confirmed ${dmy(r[R.conf])}</span>` : '<span class="warn">Waiting</span>']), [])
      + (list.length > top.length ? `<div class="sub" style="padding:8px">Showing 300 of ${list.length}. The top tick box selects all.</div>` : '')
    : '<div class="empty">No rates added yet.</div>';
  if ($('rcAll')) $('rcAll').checked = list.length > 0 && list.every(r => sel.has(r[R.key]));
  const waiting = rates.filter(r => r[R.status] !== 'Confirmed'), picked = waiting.filter(r => sel.has(r[R.key]));
  $('rcWaiting').textContent = !rates.length ? 'Add the new rate in step ① first.'
    : !waiting.length ? 'All your rates are confirmed. Go to Result.'
    : picked.length ? `${picked.length} ticked rate(s) will be marked confirmed.`
    : `${waiting.length} rate(s) are waiting. "Yes" confirms all of them. If only some are confirmed, tick those in step ① first.`;
  $('rcConfirm').disabled = !rates.length;
  $('rcDelete').textContent = `Delete (${sel.size})`;
  $('rcDelete').disabled = !sel.size;
  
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
  const waiting = rates.filter(r => r[R.status] !== 'Confirmed'), picked = waiting.filter(r => sel.has(r[R.key]));
  const list = (picked.length ? picked : waiting).map(r => { const c = [...r]; c[R.status] = 'Confirmed'; c[R.conf] = on; return c; });
  if (!list.length) return step(4);
  if (!confirm(`Mark ${list.length} rate(s) as confirmed on ${dmy(on)}?`)) return;
  $('rcConfirm').disabled = true;
  say('rcMsg3', 'Saving…');
  try { await saveRates(list); sel.clear(); renderRates(); say('rcMsg3'); step(4); }
  catch (e) { say('rcMsg3', e.message, 'err'); $('rcConfirm').disabled = false; }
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
    await saveRates(list); say('rcMsg', `${list.length} rates saved. When the party confirms, go to step ③.`, 'ok');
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
  if (!sales.size) throw new Error('Upload your bills first (step ②).');
  if (!rates.length) throw new Error('Add the new rate first (step ①).');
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
  const held = skip.grn + skip.gst + skip.rate;
  $('clStats').innerHTML = stat('₹ ' + money(amt('DN')), 'Party has to pay you', `${side('DN').length} debit notes`)
    + stat('₹ ' + money(amt('CN')), 'You have to give back', `${side('CN').length} credit notes`)
    + (waitN ? stat('₹ ' + money(Math.abs(waiting)), waiting >= 0 ? 'Not confirmed yet: you will get' : 'Not confirmed yet: you will give', `${qty(waitN)} bill lines`) : '')
    + (held ? stat(qty(held), 'Left out for now', `no GRN ${skip.grn} · no GST ${skip.gst} · no rate ${skip.rate}`) : '');
  $('clTable').innerHTML = groups.length
    ? groups.slice(0, 200).map(g => {
        const q = tot(g.lines, 'qty'), basic = tot(g.lines, 'basic'), total = tot(g.lines, 'total'), up = g.type === 'DN';
        return `<details class="res"><summary><b>${esc(g.item)}</b> ${esc(g.desc)}<br>
          You billed ₹${rate(g.base)}, new rate is ₹${rate(g.neu)}. ${qty(q)} pieces × ₹${rate(Math.abs(g.neu - g.base))} = ₹${money(basic)}, with GST <b>₹${money(total)}</b>
          <span class="${up ? 'ok' : 'warn'}">${up ? 'party pays you' : 'you give back'}</span></summary>
          <div class="scroll">${table(['Invoice','Invoice date','GRN No.','Qty','Amount with GST'], g.lines.map(l => [esc(l.inv), dmy(l.invDate), esc(l.grn), qty(l.qty), money(l.total)]), [3,4])}</div></details>`;
      }).join('') + (groups.length > 200 ? `<div class="sub">Showing 200 of ${groups.length}. The Excel has all of them.</div>` : '')
    : `<div class="empty">${waitN ? 'Notes can be made after the party confirms (step ③).' : 'Nothing new to debit or credit.'}</div>`;
  $('clCreate').disabled = !groups.length || session.role === 'viewer';
  $('clCreate').textContent = `Create ${groups.length} notes`;
  $('clOut').classList.remove('hide');
}
$('clRun').onclick = async () => {
  $('clRun').disabled = true; $('clOut').classList.add('hide'); $('clOpen').classList.add('hide');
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
    say('clMsg', `✔ ${made} notes created.`, 'ok'); $('clOpen').classList.remove('hide');
  } catch (e) { say('clMsg', `${e.message}\n${made} notes were saved. Press Calculate again: saved invoices are not repeated.`, 'err'); }
};
})();
