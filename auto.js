/* Auto Working: GRN exports + rate list -> debit notes. Add <script src="auto.js"></script> just before </body> in index.html */
(function (root) {
const clean = v => String(v ?? '').replace(/\u00a0/g, ' ').trim();
const nk = v => clean(v).replace(/\.0+$/, '');
const nm = v => Number(clean(v).replace(/,/g, '')) || 0;
const r2 = v => Math.round((v + Math.sign(v) * 1e-9) * 100) / 100;
function iso(v) {
  if (typeof v === 'number' && v > 19000000) v = String(v);
  if (typeof v === 'number') return new Date(Math.round((v - 25569) * 864e5)).toISOString().slice(0, 10);
  const s = clean(v); let m;
  if ((m = s.match(/^(\d{4})(\d\d)(\d\d)$/))) return `${m[1]}-${m[2]}-${m[3]}`;
  if ((m = s.match(/^(\d{4})-(\d\d)-(\d\d)/))) return m[0];
  if ((m = s.match(/^(\d\d?)[-./](\d\d?)[-./](\d{4})/))) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return '';
}
/* rates: [{order,amd,po,line,item,eff,rate}]  grn: raw export rows  claimed: {"inv|grn|item": rate diff already claimed} */
function compute(rates, grn, claimed, amdOnly) {
  const R = new Map(), seen = new Set(), debit = [], credit = [];
  const count = {done: 0, noRate: 0, passed: 0};
  rates.forEach(x => { const k = [x.po, x.line, x.item].join('|'); if (!R.has(k)) R.set(k, []); R.get(k).push(x); });
  grn.forEach(g => {
    const inv = nk(g['Vendor Inv No']), no = nk(g['GR No']), po = nk(g['PO No']), line = nk(g['PO Item']), item = nk(g['Material No']);
    const day = iso(g['GR Date']), q = nm(g['Delivered Qty']), billed = nm(g['Billed Basic Rate']);
    const id = [inv, no, po, line, item].join('|');
    if (!inv || !no || !day || !q || !billed || seen.has(id)) return;
    seen.add(id);
    const a = (R.get([po, line, item].join('|')) || []).filter(x => x.eff <= day).sort((x, y) => y.order - x.order)[0];
    if (!a) { count.noRate++; return; }
    if (amdOnly && a.amd !== amdOnly) return;
    const before = claimed[[inv, no, item].join('|')] || 0;
    const diff = r2(a.rate - billed - before);
    if (!diff) { count.done++; return; }
    if (Math.abs(nm(g['IV Rate']) - a.rate) < 0.005) { count.passed++; return; }
    const gst = nm(g['Inv Amt']) / (q * billed) > 1.11 ? 18 : 5;
    const basic = r2(q * diff), tax = r2(basic * gst / 200);
    (diff > 0 ? debit : credit).push({inv, invDate: iso(g['Invoice Date']), grn: no, po, line, item, plant: clean(g.Plant), amd: a.amd,
      billed, grnDate: day, eff: a.eff, oldEff: a.oldEff || '', newRate: a.rate, diff, qty: q, gst, basic, cgst: tax, sgst: tax, total: r2(basic + 2 * tax)});
  });
  return {debit, credit, count};
}
const dmy_ = d => d ? d.split('-').reverse().join('-') : '';
/* internal: same columns as the company Working sheet, with live formulas. info(line) -> {dn, name, party} */
function internalRows(lines, info) {
  const rows = [['Inv. No.','GRN Status','Date','PO No.','Line. No.','Plant Code','Track','GRN No.','GRN Dt.','Customer Name','Item code','Item Name','Unit','Quantity','Pass Qty.','Qty. Diff.','Remar-3','Amd. NO.','Inv. Rate','Pass By','New rate','Diff.','Basic Amount','CGST','SGST','Total Amount','Remark','Our Debit Note']];
  lines.forEach((l, i) => {
    const r = i + 2, x = info(l), f = (v, fx) => ({t: 'n', v, f: fx});
    rows.push([l.inv, 'GRN Done', dmy_(l.invDate), l.po, l.line, l.plant, l.po + l.line + l.plant + l.item, l.grn, dmy_(l.grnDate), x.party, l.item, x.name, 'Nos',
      l.qty, l.qty, f(0, `N${r}-O${r}`), 'OK', l.amd, l.billed, r2(l.newRate - l.billed - l.diff) ? r2(l.newRate - l.diff) : '', l.newRate,
      f(l.diff, `ROUND(U${r}-IF(T${r}="",S${r},T${r}),2)`), f(l.basic, `ROUND(O${r}*V${r},2)`), f(l.cgst, `ROUND(W${r}*${l.gst / 2}/100,2)`), f(l.sgst, `X${r}`), f(l.total, `W${r}+X${r}+Y${r}`),
      l.diff > 0 ? 'Rate Increase' : 'Rate Reduced', x.dn]);
  });
  return rows;
}
/* for the other party: rate statement and the invoice / GRN proof */
function partyRows(lines, info) {
  const g = new Map();
  lines.forEach(l => { const k = [info(l).party, l.item, l.po, l.line, l.plant, l.amd, l.billed, l.newRate, l.diff, l.gst].join('|'); if (!g.has(k)) g.set(k, []); g.get(k).push(l); });
  const statement = [['Party','Plant','Item Code','Item Name','PO No.','Line','Old Rate','Old Rate WEF','New Rate','New Rate WEF','Rate Difference','Quantity','Basic Amount','GST %','CGST','SGST','Total Amount']];
  g.forEach(a => {
    const l = a[0], x = info(l), add = k => r2(a.reduce((t, y) => t + y[k], 0));
    statement.push([x.party, l.plant, l.item, x.name, l.po, l.line, r2(l.newRate - l.diff), dmy_(l.oldEff), l.newRate, dmy_(l.eff), l.diff, add('qty'), add('basic'), l.gst, add('cgst'), add('sgst'), add('total')]);
  });
  const detail = [['Party','Item Code','PO No.','Line','Invoice No.','Invoice Date','GRN No.','GRN Date','Quantity','Old Rate','New Rate','Rate Difference','Basic Amount','CGST','SGST','Total Amount']];
  lines.forEach(l => detail.push([info(l).party, l.item, l.po, l.line, l.inv, dmy_(l.invDate), l.grn, dmy_(l.grnDate), l.qty, r2(l.newRate - l.diff), l.newRate, l.diff, l.basic, l.cgst, l.sgst, l.total]));
  return {statement, detail};
}
if (typeof module !== 'undefined') { module.exports = {compute, iso, nk, nm, internalRows, partyRows}; return; }

/* ---------- two profiles, each with its own screen ---------- */
document.head.insertAdjacentHTML('beforeend', `<style>
.full{position:fixed;inset:0;z-index:50;background:var(--bg);overflow:auto}
#chooser{display:flex;align-items:center;justify-content:center;padding:16px}
.profiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:18px;width:min(680px,100%)}
.profiles button{padding:38px 20px;border-radius:18px;font-size:17px;border-top:6px solid}
.profiles small{display:block;margin-top:8px;font-weight:400;color:var(--muted)}
#rw{--acc:#6d5ae6}
#rw header{display:flex;gap:10px;align-items:center;flex-wrap:wrap;padding:14px 18px;background:var(--acc);color:#fff}
#rw header h1{font-size:18px;margin:0;flex:1}
#rw .wrap{max-width:900px;margin:0 auto;padding:20px 12px}
#rw .card{border-left:4px solid var(--acc)}
#rw .primary{background:var(--acc);border-color:var(--acc)}
</style>`);
document.body.insertAdjacentHTML('beforeend', `
<div id="chooser" class="full hide"><div class="profiles">
  <button data-mode="rate" style="border-top-color:#6d5ae6">Rate Working<small>Old rate, new rate and difference</small></button>
  <button data-mode="main" style="border-top-color:#18a957">Debit Note &amp; Annexure<small>Notes, details and print</small></button>
</div></div>
<div id="rw" class="full hide">
  <header><h1>Old / New Rate Working</h1><button id="rwSwitch">Change profile</button><button id="rwOut">Log out</button></header>
  <div class="wrap">
    <div class="card"><h2>Step 1: choose files</h2><div class="grid">
      <div><label>GRN export files (select all)</label><input type="file" id="aGrn" accept=".xls,.xlsx" multiple></div>
      <div><label>Rate list (file with a "Rates" sheet)</label><input type="file" id="aRate" accept=".xlsx"></div>
      <div><label>Amendment No. (blank = all)</label><input id="aAmd"></div>
      <div><label>First debit note No.</label><input id="aNo" placeholder="GPDN1-2627-100"></div>
      <div><label>Debit note date</label><input type="date" id="aDate"></div>
    </div><br><button class="primary" id="aRun">Calculate</button><div class="msg" id="aMsg"></div></div>
    <div class="card hide" id="aResult"><h2>Step 2: check the result</h2><div class="stats" id="aStats"></div><div class="scroll" id="aTable"></div></div>
    <div class="card hide" id="aFiles"><h2>Download Excel files</h2><div class="toolbar"><button class="primary" id="aInt">Internal working (for company)</button><button class="primary" id="aParty">Party statement (to share)</button></div></div>
    <div class="card hide" id="aSaveCard"><h2>Step 3: save</h2><div class="toolbar"><button class="primary" id="aSave">Save debit notes</button></div><div class="msg" id="aSaveMsg"></div></div>
  </div></div>`);
const modeKey = () => 'dn_mode_' + session.token.slice(0, 12);
const hideBoth = () => { $('chooser').classList.add('hide'); $('rw').classList.add('hide'); };
function open_(mode) {
  hideBoth();
  if (!mode) return $('chooser').classList.remove('hide');
  sessionStorage.setItem(modeKey(), mode);
  if (mode === 'rate') { $('rw').classList.remove('hide'); $('rw').scrollTop = 0; } else go('dashboard');
}
$('chooser').onclick = e => { const b = e.target.closest('[data-mode]'); if (b) open_(b.dataset.mode); };
$('rwSwitch').onclick = () => open_('');
const oldLogout = logout;
logout = function () { hideBoth(); pendingNotes = []; credits = []; $('aResult').classList.add('hide'); $('aSaveCard').classList.add('hide'); $('aFiles').classList.add('hide'); say('aMsg'); oldLogout(); };
$('logout').onclick = logout;
$('rwOut').onclick = () => logout();
const oldNav = buildNav;
buildNav = function () {
  oldNav();
  if (session.role === 'viewer') return hideBoth();
  $('navList').insertAdjacentHTML('afterbegin', '<div class="nav" data-p="switch" title="Change profile"><i data-lucide="repeat"></i><span>Change profile</span></div>');
  window.lucide?.createIcons();
  setTimeout(() => open_(sessionStorage.getItem(modeKey()) || '')); // after the normal first screen is ready
};
const oldGo = go;
go = function (p) { if (p === 'switch') return open_(''); oldGo(p); };

const book = async f => XLSX.read(await f.arrayBuffer(), {type: 'array'});
const json = ws => XLSX.utils.sheet_to_json(ws, {raw: true, defval: ''});
let credits = [], pendingNotes = [], fileName = '', allLines = [], info;
['aGrn','aRate','aAmd','aNo','aDate'].forEach(id => $(id).onchange = () => { pendingNotes = []; credits = []; $('aResult').classList.add('hide'); $('aSaveCard').classList.add('hide'); });
$('aRun').onclick = async () => {
  const files = [...$('aGrn').files], rf = $('aRate').files[0], first = $('aNo').value.trim().match(/^(.*?)(\d+)$/), day = $('aDate').value;
  pendingNotes = []; credits = []; $('aResult').classList.add('hide'); $('aSaveCard').classList.add('hide'); $('aFiles').classList.add('hide'); say('aSaveMsg');
  if (!files.length || !rf || !first || !day) return say('aMsg', 'Select the GRN files and rate list, and fill the first note number (ending in digits) and date.', 'err');
  $('aRun').disabled = true; say('aMsg', 'Calculating…');
  try {
    await load(); // latest saved notes, so nothing is claimed twice
    const ws = (await book(rf)).Sheets.Rates;
    if (!ws) throw new Error('The rate file has no sheet named "Rates".');
    const rates = json(ws).map(x => ({order: nm(x.Order), amd: nk(x['Amd No']), po: nk(x['PO No']), line: nk(x['PO Item']), item: nk(x.Material), eff: iso(x['Eff Date']), oldEff: iso(x['Old Eff Date'] || ''), rate: nm(x['New Rate'])}))
      .filter(x => x.order && x.po && x.item && x.eff && x.rate);
    if (!rates.length) throw new Error('No rates found. Columns needed: Order, Amd No, PO No, PO Item, Material, Eff Date, New Rate.');
    const grn = [];
    for (const f of files) {
      const wb = await book(f);
      wb.SheetNames.forEach(n => { const rows = json(wb.Sheets[n]); if (rows.length && 'GR No' in rows[0] && 'Billed Basic Rate' in rows[0]) rows.forEach(r => grn.push(r)); });
    }
    if (!grn.length) throw new Error('No GRN rows found in the selected files.');
    const claimed = {}, known = {};
    notes.forEach((h, dn) => {
      const item = nk(h[S.item]); known[item] = h;
      (linesBy.get(dn) || []).forEach(l => { const k = [nk(l[D.inv]), nk(l[D.grn]), item].join('|'); claimed[k] = (claimed[k] || 0) + N(l[D.diff]); });
    });
    const out = compute(rates, grn, claimed, $('aAmd').value.trim());
    credits = out.credit;
    const groups = new Map();
    out.debit.forEach(l => { const k = [l.amd, l.po, l.line, l.item, l.plant, l.billed, l.newRate, l.diff, l.gst].join('|'); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(l); });
    let n = Number(first[2]);
    pendingNotes = [...groups.values()].map(g => {
      let dn; do { dn = first[1] + String(n++).padStart(first[2].length, '0'); } while (notes.has(dn));
      const a = g[0], h = known[a.item], add = k => r2(g.reduce((t, l) => t + l[k], 0));
      return {dn,
        summary: [dn, day, a.item, h ? h[S.desc] : a.item, add('qty'), 'Nos', a.billed, a.newRate, a.diff, add('basic'), add('cgst'), add('sgst'), add('total'), a.gst, a.po, a.line, h ? h[S.hsn] : '', a.plant, a.inv],
        lines: g.map(l => [dn, day, l.inv, l.invDate, l.grn, l.qty, l.diff, l.basic, l.cgst, l.sgst, 0, l.total])};
    });
    fileName = 'Rate working ' + day;
    const dnOf = new Map();
    pendingNotes.forEach((x, i) => [...groups.values()][i].forEach(l => dnOf.set(l, x.dn)));
    allLines = [...out.debit, ...out.credit];
    info = l => ({dn: dnOf.get(l) || '', name: known[l.item] ? known[l.item][S.desc] : '', party: (addr.get(l.plant) || [])[1] || 'Bajaj Auto Ltd.'});
    $('aFiles').classList.toggle('hide', !allLines.length);
    $('aStats').innerHTML = stat(pendingNotes.length, 'Debit notes') + stat(out.debit.length, 'Invoice lines') + stat('₹ ' + money(out.debit.reduce((t, l) => t + l.total, 0)), 'Debit total')
      + stat(credits.length, 'Credit lines') + stat(out.count.done, 'Nothing to claim') + stat(out.count.passed, 'Already passed by party') + stat(out.count.noRate, 'No rate in list');
    $('aTable').innerHTML = table(['Debit Note','Item','Plant','Old rate','New rate','Diff.','Qty','Total'],
      pendingNotes.map(x => { const h = x.summary; return [esc(x.dn), esc(h[S.item]), esc(h[S.plant]), rate(h[S.invRate]), rate(h[S.newRate]), rate(h[S.diff]), qty(h[S.qty]), money(h[S.total])]; }), [3,4,5,6,7]);
    $('aResult').classList.remove('hide');
    $('aSaveCard').classList.toggle('hide', !pendingNotes.length);
    $('aSave').disabled = !pendingNotes.length;
    say('aMsg', 'Done. Check the result below.', 'ok');
  } catch (e) { say('aMsg', e.message, 'err'); }
  finally { $('aRun').disabled = false; }
};
$('aSave').onclick = async () => {
  if (!pendingNotes.length) return;
  const batches = [[]]; let size = 0, done = 0;
  pendingNotes.forEach(x => { if (size && size + x.lines.length > 2000) { batches.push([]); size = 0; } batches.at(-1).push(x); size += x.lines.length + 1; });
  $('aSave').disabled = $('aRun').disabled = true;
  try {
    for (let i = 0; i < batches.length; i++) {
      say('aSaveMsg', `Saving part ${i + 1} of ${batches.length}… keep this page open`);
      await api('import', {file: fileName, notes: batches[i], address: []});
      done += batches[i].length;
    }
    pendingNotes = []; await load();
    say('aSaveMsg', `✔ Saved ${done} debit notes. Use "Change profile" to print the annexure.`, 'ok');
  } catch (e) { say('aSaveMsg', `${e.message}\n${done} notes saved. Press Save again; nothing will be doubled.`, 'err'); $('aSave').disabled = false; }
  $('aRun').disabled = false;
};
const sheet = rows => { const ws = XLSX.utils.aoa_to_sheet(rows); ws['!cols'] = rows[0].map(h => ({wch: Math.max(12, String(h).length + 2)})); return ws; };
function download(name, sheets) {
  const wb = XLSX.utils.book_new();
  sheets.forEach(([n, rows]) => XLSX.utils.book_append_sheet(wb, sheet(rows), n));
  XLSX.writeFile(wb, name + ' ' + $('aDate').value + '.xlsx');
}
$('aInt').onclick = () => download('Internal rate working', [['Working', internalRows(allLines, info)]]);
$('aParty').onclick = () => {
  const up = partyRows(allLines.filter(l => l.diff > 0), info), down = partyRows(allLines.filter(l => l.diff < 0), info);
  download('Party rate difference', [['Debit statement', up.statement], ['Debit invoice GRN', up.detail], ['Credit statement', down.statement], ['Credit invoice GRN', down.detail]]);
};
})(this);
