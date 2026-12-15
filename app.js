'use strict';
{
/* ================= พื้นฐาน ================= */
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const TM = ['ม.ค.','ก.พ.','มี.ค.','เม.ย.','พ.ค.','มิ.ย.','ก.ค.','ส.ค.','ก.ย.','ต.ค.','พ.ย.','ธ.ค.'];
const TYPES = ['เช่า','ขาย','ซาก/ปรับปรุง','ซ่อม/อื่นๆ'];
const SRCS = ['TSN','จีน','ผู้ขายอื่น','ปรับยอดตรวจนับ','รับคืนจากลูกค้า'];
const REASONS = ['ชำรุด','สูญหาย','ตัดสต็อกประจำปี','ตรวจนับไม่พบ'];
const today = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0'); };
const th = iso => { if (!iso) return ''; const [y,m,d] = iso.slice(0,10).split('-'); return +d + ' ' + TM[m-1] + ' ' + String(+y+543).slice(2); };
const baht = (n, dp=0) => '฿' + Number(n||0).toLocaleString('th-TH', {minimumFractionDigits:dp, maximumFractionDigits:dp});
const nf = n => Number(n||0).toLocaleString('th-TH', {maximumFractionDigits:2});
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now() + '-' + Math.random().toString(36).slice(2));
const sb = supabase.createClient(CFG.url, CFG.key, { auth: { persistSession: true, autoRefreshToken: true } });

/* ---------- IndexedDB (เก็บข้อมูลในเครื่อง เปิดแอปได้ทันที/ออฟไลน์) ---------- */
const idb = (() => {
  let p;
  const open = () => p || (p = new Promise((res, rej) => {
    const r = indexedDB.open('store', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  }));
  const tx = async (mode, fn) => { try { const db = await open(); return await new Promise(res => { const t = db.transaction('kv', mode); const r = fn(t.objectStore('kv')); t.oncomplete = () => res(r && r.result); t.onerror = () => res(undefined); }); } catch (e) { return undefined; } };
  return { get: k => tx('readonly', s => s.get(k)), set: (k, v) => tx('readwrite', s => s.put(v, k)), clear: () => tx('readwrite', s => s.clear()) };
})();

/* ================= สถานะ ================= */
let me = null;                    // {id,email,name,role}
let srv = { items:{}, lots:{}, moves:{}, cursor:null };   // ข้อมูลจากเซิร์ฟเวอร์
let queue = [];                   // งานที่รอส่ง (บันทึกแบบทันที ส่งเบื้องหลัง)
let S = null;                     // ข้อมูลที่แสดง (เซิร์ฟเวอร์ + งานที่รอส่ง)
let cur = 'home', sel = null, showN = 100, filt = 'all', q = '', tq = '', tk = 'all', rm = today().slice(0,7), asOf = today();
let cart = [], form = { cust:'', type:'เช่า', tech:'', date:today(), note:'' };
let rcv = { code:'', isNew:false, name:'', unit:'ชิ้น', qty:1, cost:'', src:'TSN', ref:'', date:today() };
let lastUndo = null, tmr = null, pulling = false, again = false, flushing = false, online = navigator.onLine, saveT = null;

const canEdit = () => me && (me.role === 'admin' || me.role === 'edit');

/* ================= คำนวณข้อมูลที่แสดง ================= */
function fifoOf(i, qty) { const r = []; let n = qty; for (const l of i.lots) { if (n <= 0) break; if (l.left > 0) { const t = Math.min(n, l.left); r.push({ lot:l, take:t }); n -= t; } } return r; }

const ALIAS = { 'ชาญณณงค์':'ชาญณรงค์' };   // ชื่อช่างที่พิมพ์ผิดใน Excel
function derive() {
  const items = {}, lots = {};
  for (const i of Object.values(srv.items)) items[i.code] = { ...i, min:+i.min_qty, lots:[], qty:0, val:0 };
  for (const l of Object.values(srv.lots)) { const x = { ...l, qty:+l.qty, left:+l.left_qty, cost:+l.cost }; lots[l.id] = x; items[l.item] && items[l.item].lots.push(x); }
  const sortLots = i => i.lots.sort((a,b) => a.recv_date < b.recv_date ? -1 : a.recv_date > b.recv_date ? 1 : a.id < b.id ? -1 : 1);
  Object.values(items).forEach(sortLots);
  let moves = Object.values(srv.moves).map(m => ({ ...m, tech: ALIAS[m.tech] || m.tech, qty:+m.qty, cost:+m.cost, price: m.price == null ? null : +m.price }));
  // ใส่งานที่ยังไม่ถึงเซิร์ฟเวอร์ ให้หน้าจอเปลี่ยนทันที
  for (const op of queue) {
    if (op.status === 'err') continue;
    const p = op.p, mk = o => moves.push({ id:'q'+moves.length, doc:'รอซิงก์', pending:true, move_date:p.date, void:false, ...o });
    if (op.fn === 'issue' || op.fn === 'adjust') {
      const ls = op.fn === 'issue' ? p.lines : [{ item:p.item, qty:p.qty }];
      for (const ln of ls) { const i = items[ln.item]; if (!i) continue;
        for (const x of fifoOf(i, ln.qty)) { x.lot.left -= x.take;
          mk(op.fn === 'issue' ? { kind:'OUT', item:i.code, lot:x.lot.id, qty:x.take, cost:x.lot.cost, from_txt:'คลัง', to_txt:p.cust, job_type:p.type, tech:p.tech, price: ln.price ? +ln.price : null, note:p.note }
                               : { kind:'ADJ', item:i.code, lot:x.lot.id, qty:x.take, cost:x.lot.cost, from_txt:'คลัง', to_txt:p.reason, note:p.note }); } }
    } else if (op.fn === 'receive') {
      if (!items[p.item]) items[p.item] = { code:p.item, name:p.new_name || p.item, unit:p.new_unit || 'ชิ้น', src:p.src, min:1, active:true, lots:[], qty:0, val:0 };
      const l = { id:'(รอซิงก์)', item:p.item, qty:+p.qty, left:+p.qty, cost:+p.cost, src:p.src, ref:p.ref, recv_date:p.date, doc:'รอซิงก์', pending:true };
      items[p.item].lots.push(l); sortLots(items[p.item]);
      mk({ kind:'IN', item:p.item, lot:l.id, qty:+p.qty, cost:+p.cost, from_txt:[p.src, p.ref].filter(Boolean).join(' · '), to_txt:'คลัง' });
    } else if (op.fn === 'void_doc') {
      for (const m of moves) if (m.doc === p.doc && !m.void) {
        const l = lots[m.lot];
        if (l) { if (m.kind === 'IN') l.left = 0; else if (m.kind === 'OUT' || m.kind === 'ADJ') l.left += m.qty; }
        m.void = true;
      }
    } else if (op.fn === 'item') { const i = items[p.code]; if (i) Object.assign(i, p.set.min_qty != null ? { min:+p.set.min_qty } : {}, p.set); }
  }
  const used = {};
  for (const m of moves) if (!m.void && (m.kind === 'OUT' || m.kind === 'HIST')) used[m.item] = (used[m.item]||0) + m.qty;
  for (const i of Object.values(items)) { i.qty = 0; i.val = 0; for (const l of i.lots) { i.qty += l.left; i.val += l.left * l.cost; } i.s = (i.code + ' ' + i.name).toLowerCase(); }
  moves.sort((a,b) => a.move_date < b.move_date ? 1 : a.move_date > b.move_date ? -1 : (b.pending?1:0) - (a.pending?1:0) || (+b.id||0) - (+a.id||0));
  S = { map:items, items:Object.values(items).filter(i => i.active !== false || i.qty > 0).sort((a,b) => a.code < b.code ? -1 : 1), lots:Object.values(lots), moves, used };
}

/* ================= ซิงก์กับเซิร์ฟเวอร์ ================= */
async function fetchAll(table, since) {
  const out = []; let from = 0;
  for (;;) {
    let r = sb.from(table).select('*').order('updated_at').order(table === 'items' ? 'code' : 'id').range(from, from + 999);
    if (since) r = r.gt('updated_at', since);
    const { data, error } = await r; if (error) throw error;
    out.push(...data); if (data.length < 1000) return out; from += 1000;
  }
}
async function pull() {
  if (!me || !['admin','edit','view'].includes(me.role)) return;
  if (pulling) { again = true; return; }
  pulling = true; setSync();
  try {
    // ย้อน 2 นาทีกันพลาดรายการที่บันทึกพร้อมกัน (ซ้ำได้ไม่เป็นไร)
    const since = srv.cursor ? new Date(new Date(srv.cursor).getTime() - 120000).toISOString() : null;
    const [a, b, c] = await Promise.all([fetchAll('items', since), fetchAll('lots', since), fetchAll('moves', since)]);
    let mx = srv.cursor;
    for (const r of a) { srv.items[r.code] = r; if (!mx || r.updated_at > mx) mx = r.updated_at; }
    for (const r of b) { srv.lots[r.id] = r; if (!mx || r.updated_at > mx) mx = r.updated_at; }
    for (const r of c) { srv.moves[r.id] = r; if (!mx || r.updated_at > mx) mx = r.updated_at; }
    srv.cursor = mx;
    const done = queue.some(o => o.status === 'done');
    queue = queue.filter(o => o.status !== 'done');
    if (a.length || b.length || c.length || done) { derive(); render(true); saveLocal(); if (done) saveQueue(); }
    online = true;
  } catch (e) { if (isNet(e)) online = false; else console.warn(e); }
  pulling = false; setSync();
  if (again) { again = false; pull(); }
}
const isNet = e => !e || !e.code && /fetch|network|load failed|timeout/i.test(String(e.message || e));
function saveLocal() { clearTimeout(saveT); saveT = setTimeout(() => idb.set('srv:' + me.id, srv), 300); }
function saveQueue() { return idb.set('queue:' + me.id, queue); }

let pullT = null;
const soon = () => { clearTimeout(pullT); pullT = setTimeout(pull, 250); };

async function flush() {
  if (flushing || !me) return;
  flushing = true; setSync();
  let changed = false;
  for (const op of queue) {
    if (op.status !== 'wait') continue;
    let res;
    try {
      if (op.fn === 'item') res = await sb.from('items').update(op.p.set).eq('code', op.p.code);
      else if (op.fn === 'void_doc') res = await sb.rpc('void_doc', { p_doc: op.p.doc });
      else res = await sb.rpc(op.fn, { p: op.p });
    } catch (e) { res = { error: e }; }
    if (res.error) {
      if (isNet(res.error)) { online = false; break; }
      op.status = 'err'; op.err = res.error.message; changed = true;
      toast('บันทึกไม่สำเร็จ: ' + res.error.message);
    } else {
      online = true; op.status = 'done'; op.doc = res.data; changed = true;
      if (typeof res.data === 'string') { toast('บันทึก ' + res.data + ' แล้ว', { doc: res.data }); }
    }
  }
  if (changed) { await saveQueue(); derive(); render(true); }
  flushing = false; setSync();
  if (changed) await pull();
}

function enqueue(fn, p, msg) {
  const op = { cid: p.cid || uid(), fn, p, status:'wait', at:Date.now() };
  op.p.cid = op.cid;
  queue.push(op); saveQueue(); derive(); render(true);
  if (msg) toast(msg, { cid: op.cid });
  flush();
  return op;
}

function setSync() {
  const el = $('#sync'), t = $('#synct'); if (!el) return;
  const wait = queue.filter(o => o.status === 'wait').length, err = queue.filter(o => o.status === 'err').length;
  el.className = 'pill ' + (err ? 'bad' : !online ? 'off' : (wait || pulling || flushing) ? 'busy' : '');
  t.textContent = err ? 'ผิดพลาด ' + err + ' รายการ' : !online ? (wait ? 'ออฟไลน์ · รอส่ง ' + wait : 'ออฟไลน์') : wait ? 'กำลังส่ง ' + wait + ' รายการ…' : (pulling || flushing) ? 'กำลังซิงก์…' : 'ซิงก์แล้ว';
  const bad = queue.filter(o => o.status === 'err');
  $('#bad').innerHTML = bad.map(o => `<div class="warn"><span>บันทึกไม่สำเร็จ (${esc(opName(o))}): ${esc(o.err)}</span><span><button class="sm" data-retry="${esc(o.cid)}">ลองใหม่</button> <button class="sm" data-drop="${esc(o.cid)}">ทิ้งรายการนี้</button></span></div>`).join('');
}
const opName = o => ({ issue:'เบิก ' + (o.p.cust||''), receive:'รับเข้า ' + (o.p.item||''), adjust:'ตัดสต็อก ' + (o.p.item||''), void_doc:'ยกเลิก ' + (o.p.doc||''), item:'แก้ ' + (o.p.code||'') })[o.fn] || o.fn;

/* ================= ตัวช่วยหน้าจอ ================= */
function toast(t, undo) { $('#toastt').textContent = t; $('#undo').style.display = undo && canEdit() ? '' : 'none'; lastUndo = undo || null; $('#toast').classList.add('show'); clearTimeout(tmr); tmr = setTimeout(() => $('#toast').classList.remove('show'), 6000); }
const status = i => i.qty <= 0 ? '<span class="tag out">หมด</span>' : i.qty <= i.min ? '<span class="tag low">ใกล้หมด</span>' : '';
function suggest(s) { s = s.trim().toLowerCase(); if (!s) return []; const t = s.split(/\s+/); const r = S.items.filter(i => t.every(w => i.s.includes(w))); r.sort((a,b) => (b.code.toLowerCase().startsWith(s)) - (a.code.toLowerCase().startsWith(s)) || (S.used[b.code]||0) - (S.used[a.code]||0)); return r.slice(0, 8); }
function bars(rows, fmt) { const mx = Math.max(1, ...rows.map(r => r[1])); return '<div class="bars">' + (rows.length ? rows.map(r => `<div class="b"><span title="${esc(r[0])}">${esc(r[0])}</span><span class="t"><i style="width:${(r[1]/mx*100).toFixed(1)}%"></i></span><span class="num">${fmt(r[1])}</span></div>`).join('') : '<p class="mut">ไม่มีข้อมูล</p>') + '</div>'; }
function group(a, key, val) { const m = {}; for (const x of a) { const k = key(x) || 'ไม่ระบุ'; m[k] = (m[k]||0) + val(x); } return Object.entries(m).sort((a,b) => b[1] - a[1]); }
const outs = () => S.moves.filter(m => !m.void && (m.kind === 'OUT' || m.kind === 'HIST'));
const iname = m => S.map[m.item]?.name || m.item;

function mvRow(m) {
  const plus = m.kind === 'IN' || m.kind === 'OB';
  const lot = m.lot ? ' · ' + esc(m.lot) : '';
  return `<div class="mv ${m.void ? 'void' : ''}" data-item="${esc(m.item)}" style="cursor:pointer"><div><small>${th(m.move_date)}</small><br><small>${m.pending ? '<span class="tag wait">รอซิงก์</span>' : esc(m.doc)}</small></div>
  <div><b style="font-weight:500">${esc(iname(m))}</b> <small>${esc(m.item)}</small>
  <div class="path">${plus ? `<span>${esc(m.from_txt)}</span><span class="ar">→</span><span>คลัง${lot}</span>` : `<span>คลัง${lot}</span><span class="ar">→</span><span>${esc(m.to_txt)}${m.tech ? ' · ' + esc(m.tech) : ''}</span>`}</div></div>
  <div class="n ${plus ? 'plus' : 'minus'}">${plus ? '+' : '−'}${nf(m.qty)}<br><small>${baht(m.qty * m.cost)}</small></div></div>`;
}
const sugBox = (list, attr) => list.length ? `<div class="box">${list.map(i => `<div class="row" tabindex="0" ${attr}="${esc(i.code)}"><div><b>${esc(i.name)}</b><br><small>${esc(i.code)} · ${esc(i.src||'')}</small></div><div class="r"><b class="num">${nf(i.qty)}</b> <small>${esc(i.unit)}</small></div></div>`).join('')}</div>` : '';

/* ================= หน้าต่างๆ ================= */
const view = $('#view'), pn = $('#pn');

function vHome() {
  let qty = 0, val = 0, out = 0, low = 0;
  for (const i of S.items) { qty += i.qty; val += i.val; if (i.qty <= 0) out++; else if (i.qty <= i.min) low++; }
  const all = outs(), t = today(), mk = t.slice(0,7), y = t.slice(0,4);
  const mo = all.filter(x => x.move_date.startsWith(mk)), moV = mo.reduce((s,x) => s + x.qty*x.cost, 0);
  const by = {}; for (const x of all) if (x.move_date.startsWith(y)) { const k = x.move_date.slice(5,7); by[k] = (by[k]||0) + x.qty*x.cost; }
  const mx = Math.max(1, ...Object.values(by));
  const need = S.items.filter(i => i.qty <= 0 && S.used[i.code]).sort((a,b) => S.used[b.code] - S.used[a.code]).slice(0, 8);
  view.innerHTML = `
  <section class="hero">
   <h1>มูลค่าสต็อกคงเหลือ ${baht(val)}</h1>
   <div class="mut">${nf(S.items.length)} รหัส · ${nf(S.lots.filter(l => l.left > 0).length)} ล็อตที่มีของ · ${nf(qty)} ชิ้น</div>
   <div class="cols" aria-label="ต้นทุนการเบิกรายเดือน">${TM.map((m,k) => { const kk = String(k+1).padStart(2,'0'), v = by[kk]||0; return `<div class="${kk === t.slice(5,7) ? 'now' : ''}" title="${m} ${baht(v)}"><span>${v ? Math.round(v/1000) + 'k' : ''}</span><i style="height:${(v/mx*80).toFixed(1)}%"></i><span>${m}</span></div>`; }).join('')}</div>
   <div class="mut" style="margin-top:8px">ต้นทุนอะไหล่ที่เบิกออกรายเดือน ปี ${+y+543}</div>
  </section>
  <div class="figs">
   <div><small>เบิกเดือนนี้</small><b>${baht(moV)}</b><small>${nf(mo.length)} รายการ</small></div>
   <div class="hot"><small>หมดสต็อก</small><b>${nf(out)}</b><small>รหัส</small></div>
   <div><small>ใกล้หมด</small><b>${nf(low)}</b><small>ถึงจุดสั่งซื้อ</small></div>
  </div>
  <div class="grid">
   <div><h2>ของหมดที่ใช้บ่อย: ควรสั่งเพิ่ม</h2><div class="list">${need.map(i => `<div class="row" tabindex="0" data-item="${esc(i.code)}"><div><b>${esc(i.name)}</b><br><small>${esc(i.code)} · ${esc(i.src||'')}</small></div><div class="r"><span class="tag out">หมด</span><br><small>เบิกแล้ว ${nf(S.used[i.code])} ${esc(i.unit)}</small></div></div>`).join('') || '<p class="empty">ไม่มี</p>'}</div></div>
   <div><h2>ความเคลื่อนไหวล่าสุด</h2><div class="list">${S.moves.filter(m => m.kind !== 'OB').slice(0, 8).map(mvRow).join('') || '<p class="empty">ยังไม่มี</p>'}</div></div>
  </div>`;
}

function vStock() {
  const F = [['all','ทั้งหมด'],['TSN','TSN'],['จีน','จีน'],['low','ใกล้หมด'],['out','หมด']];
  view.innerHTML = `<h1>สต็อก</h1>
  <div class="card" style="display:grid;gap:12px">
   <input id="q" type="search" placeholder="ค้นหารหัสหรือชื่อ เช่น timer, C2-0020" value="${esc(q)}" autocomplete="off" aria-label="ค้นหาอะไหล่">
   <div class="chips" id="filt">${F.map(f => `<button data-f="${f[0]}" class="${filt === f[0] ? 'on' : ''}">${f[1]}</button>`).join('')}</div>
  </div><div id="res"></div>`;
  stockRes();
}
function stockRes() {
  const t = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const r = S.items.filter(i => (filt === 'all' || i.src === filt || (filt === 'out' && i.qty <= 0) || (filt === 'low' && i.qty > 0 && i.qty <= i.min)) && t.every(w => i.s.includes(w)));
  const v = r.reduce((s,i) => s + i.val, 0);
  $('#res').innerHTML = `<div class="between" style="margin:0 4px 8px"><small>${nf(r.length)} รหัส · มูลค่า ${baht(v)}</small></div>
  <div class="list">${r.slice(0, showN).map(i => `<div class="row" tabindex="0" data-item="${esc(i.code)}"><div><b>${esc(i.name)}</b>${status(i)}<br><small>${esc(i.code)} · ${esc(i.src||'')} · ${i.lots.filter(l => l.left > 0).length} ล็อต</small></div><div class="r"><b class="num">${nf(i.qty)}</b> <small>${esc(i.unit)}</small><br><small>${baht(i.val)}</small></div></div>`).join('') || '<p class="empty">ไม่พบอะไหล่</p>'}</div>
  ${r.length > showN ? `<p style="text-align:center"><button data-act="more">แสดงเพิ่ม (${nf(r.length - showN)})</button></p>` : ''}`;
}

const noEdit = () => { view.innerHTML = `<h1>ดูอย่างเดียว</h1><p class="card">บัญชีนี้ดูสต็อก เส้นทาง และรายงานได้ แต่บันทึกไม่ได้ ติดต่อแอดมินถ้าต้องการสิทธิ์แก้ไข</p>`; };

function vIssue() {
  if (!canEdit()) return noEdit();
  view.innerHTML = `<h1>เบิกอะไหล่</h1><p class="mut" style="margin-top:0">ระบบตัดล็อตเก่าก่อน (FIFO) และคิดต้นทุนให้เอง</p>
  <div class="card">
   <label for="q2">เพิ่มอะไหล่ (รหัสหรือชื่อ)</label>
   <div style="display:flex;gap:8px"><input id="q2" autocomplete="off" placeholder="พิมพ์ เช่น timer หรือ 0189"><button data-act="scan" aria-label="สแกน QR">สแกน</button></div>
   <div class="sug" id="sug"></div>
   <div id="lines"></div>
  </div>
  <div class="card form">
   <div><label for="cust">ปลายทาง: ลูกค้า / งาน</label><input id="cust" list="custs" value="${esc(form.cust)}" placeholder="เช่น รพ.ราชเวช (เช่า)"></div>
   <div><label for="tech">ผู้เบิก</label><input id="tech" list="techs" value="${esc(form.tech)}"></div>
   <div><label for="date">วันที่</label><input id="date" type="date" value="${esc(form.date)}"></div>
   <div style="grid-column:1/-1"><label>ประเภทงาน</label><div class="chips" id="typ">${TYPES.map(t => `<button data-t="${t}" class="${form.type === t ? 'on' : ''}">${t}</button>`).join('')}</div></div>
   <div style="grid-column:1/-1"><label for="note">หมายเหตุ</label><input id="note" value="${esc(form.note)}" placeholder="เช่น SN เครื่อง หรือเลขงานซ่อม"></div>
  </div>
  <div class="between"><span class="mut" id="sum"></span><button class="primary" id="saveI">บันทึกใบเบิก</button></div>`;
  lines();
}
function lines() {
  const el = $('#lines'); if (!el) return;
  let tot = 0;
  el.innerHTML = cart.map((c,k) => { const i = S.map[c.code]; if (!i) return ''; const f = fifoOf(i, c.qty), cost = f.reduce((s,x) => s + x.take*x.lot.cost, 0); tot += cost; const over = c.qty > i.qty;
    return `<div class="line"><div><b>${esc(i.name)}</b> <small>${esc(i.code)}</small><br>
    <small>คงเหลือ ${nf(i.qty)} ${esc(i.unit)}${over ? ' · <b style="color:var(--pink)">ของไม่พอ</b>' : ''}</small>
    <div class="path" style="margin-top:4px">${f.map(x => `<span class="pt">${esc(x.lot.id)}</span>×${nf(x.take)} @${baht(x.lot.cost,2)}`).join(' ')}</div>
    ${form.type === 'ขาย' ? `<div style="margin-top:8px;max-width:220px"><label for="pr${k}">ราคาขาย/ชิ้น</label><input id="pr${k}" data-pr="${k}" inputmode="decimal" value="${esc(c.price ?? '')}"></div>` : ''}
    </div><div style="display:grid;gap:6px;justify-items:end"><div class="step"><button data-dec="${k}" aria-label="ลด">−</button><input data-q="${k}" inputmode="numeric" value="${c.qty}" aria-label="จำนวน"><button data-inc="${k}" aria-label="เพิ่ม">+</button></div><small>${baht(cost,2)}</small><button class="sm" data-rm="${k}">ลบ</button></div></div>`; }).join('') || '<p class="note">ยังไม่มีรายการ · พิมพ์ค้นหาหรือกดสแกน แล้วแตะเพื่อเพิ่ม</p>';
  const s = $('#sum'); if (s) s.textContent = cart.length ? `${cart.length} รายการ · ต้นทุน ${baht(tot,2)}` : '';
}
function addToCart(code) { const c = cart.find(c => c.code === code); if (c) c.qty++; else cart.push({ code, qty:1, price:null }); }
function saveIssue() {
  form.cust = $('#cust').value.trim(); form.tech = $('#tech').value.trim(); form.date = $('#date').value || today(); form.note = $('#note').value.trim();
  if (!cart.length) return toast('ยังไม่ได้เลือกอะไหล่');
  if (!form.cust) return toast('กรอกปลายทาง (ลูกค้า/งาน) ก่อน');
  for (const c of cart) { const i = S.map[c.code]; if (!(c.qty > 0) || c.qty > i.qty) return toast('จำนวน ' + i.name + ' เกินของที่มี'); }
  enqueue('issue', { date:form.date, cust:form.cust, type:form.type, tech:form.tech, note:form.note, lines:cart.map(c => ({ item:c.code, qty:c.qty, price:c.price ? +c.price : null })) }, 'บันทึกใบเบิกแล้ว');
  cart = []; form.note = ''; vIssue();
}

function vReceive() {
  if (!canEdit()) return noEdit();
  const i = S.map[rcv.code];
  view.innerHTML = `<h1>รับเข้า</h1><p class="mut" style="margin-top:0">ทุกครั้งที่รับเข้า ระบบสร้างล็อตใหม่ พร้อมต้นทาง ราคาทุน และเลขเอกสาร</p>
  <div class="card">
   <div class="chips" style="margin-bottom:12px"><button data-m="old" class="${rcv.isNew ? '' : 'on'}">อะไหล่ที่มีอยู่</button><button data-m="new" class="${rcv.isNew ? 'on' : ''}">อะไหล่ใหม่</button></div>
   ${rcv.isNew ? `<div class="form"><div><label for="ncode">รหัสใหม่</label><input id="ncode" value="${esc(rcv.code)}" placeholder="เช่น C2-0344"></div><div><label for="nname">ชื่ออะไหล่</label><input id="nname" value="${esc(rcv.name)}"></div><div><label for="nunit">หน่วย</label><input id="nunit" value="${esc(rcv.unit)}"></div></div>`
   : i ? `<div class="between"><div><b>${esc(i.name)}</b><br><small>${esc(i.code)} · คงเหลือ ${nf(i.qty)} ${esc(i.unit)} · ทุนล่าสุด ${baht(i.lots.at(-1)?.cost, 2)}</small></div><button data-act="rclr">เปลี่ยน</button></div>`
   : `<label for="q3">ค้นหาอะไหล่</label><input id="q3" autocomplete="off" placeholder="รหัสหรือชื่อ"><div class="sug" id="sug3"></div>`}
  </div>
  <div class="card form">
   <div><label for="rq">จำนวน</label><input id="rq" inputmode="numeric" value="${esc(rcv.qty)}"></div>
   <div><label for="rc">ราคาทุน/หน่วย (บาท)</label><input id="rc" inputmode="decimal" value="${esc(rcv.cost)}"></div>
   <div><label for="rs">ต้นทาง: แหล่งที่มา</label><select id="rs">${SRCS.map(s => `<option ${rcv.src === s ? 'selected' : ''}>${s}</option>`).join('')}</select></div>
   <div><label for="rr">เลขใบส่งของ / PO</label><input id="rr" value="${esc(rcv.ref)}"></div>
   <div><label for="rd">วันที่รับ</label><input id="rd" type="date" value="${esc(rcv.date)}"></div>
  </div>
  <div class="between"><span class="mut">ระบบออกรหัสล็อตให้อัตโนมัติ</span><button class="primary" id="saveR">บันทึกรับเข้า</button></div>`;
}
function saveRecv() {
  const g = id => ($(id)?.value ?? '').trim();
  if (rcv.isNew) { rcv.code = g('#ncode').toUpperCase(); rcv.name = g('#nname'); rcv.unit = g('#nunit') || 'ชิ้น'; }
  const qty = +g('#rq'), cost = g('#rc'), src = g('#rs'), ref = g('#rr'), date = g('#rd') || today();
  if (!rcv.code) return toast('เลือกอะไหล่ก่อน');
  if (rcv.isNew) { if (S.map[rcv.code]) return toast('รหัสนี้มีอยู่แล้ว'); if (!rcv.name) return toast('กรอกชื่ออะไหล่'); }
  if (!(qty > 0)) return toast('จำนวนต้องมากกว่า 0');
  if (cost === '' || !(+cost >= 0)) return toast('กรอกราคาทุน');
  const code = rcv.code;
  enqueue('receive', { date, item:code, new_name: rcv.isNew ? rcv.name : '', new_unit: rcv.isNew ? rcv.unit : '', qty, cost:+cost, src, ref }, 'บันทึกรับเข้าแล้ว');
  rcv = { code:'', isNew:false, name:'', unit:'ชิ้น', qty:1, cost:'', src, ref:'', date:today() };
  vReceive(); openItem(code);
}

function vTrace() {
  view.innerHTML = `<h1>เส้นทางของ</h1><p class="mut" style="margin-top:0">ทุกชิ้นมีต้นทาง (มาจากไหน) และปลายทาง (ไปที่ใคร งานอะไร)</p>
  <div class="card" style="display:grid;gap:12px"><input id="tq" type="search" value="${esc(tq)}" placeholder="ค้นหา ลูกค้า ช่าง อะไหล่ เลขเอกสาร หรือล็อต" aria-label="ค้นหาเส้นทาง">
  <div class="chips">${[['all','ทั้งหมด'],['IN','รับเข้า'],['OUT','เบิกออก'],['ADJ','ตัด/ปรับ'],['void','ยกเลิกแล้ว']].map(x => `<button data-k="${x[0]}" class="${tk === x[0] ? 'on' : ''}">${x[1]}</button>`).join('')}</div></div><div id="tres"></div>`;
  traceRes();
}
function traceRes() {
  let a = S.moves.filter(m => m.kind !== 'OB');
  if (tk === 'void') a = a.filter(m => m.void); else { a = a.filter(m => !m.void); if (tk === 'OUT') a = a.filter(m => m.kind === 'OUT' || m.kind === 'HIST'); else if (tk !== 'all') a = a.filter(m => m.kind === tk); }
  const t = tq.trim().toLowerCase();
  if (t) a = a.filter(m => [m.doc, m.item, m.lot, m.from_txt, m.to_txt, m.tech, iname(m), m.note].join(' ').toLowerCase().includes(t));
  $('#tres').innerHTML = `<small style="display:block;margin:0 4px 8px">${nf(a.length)} รายการ</small><div class="list">${a.slice(0, showN).map(mvRow).join('') || '<p class="empty">ไม่พบรายการ</p>'}</div>${a.length > showN ? `<p style="text-align:center"><button data-act="more">แสดงเพิ่ม</button></p>` : ''}`;
}

/* ---------- แดชบอร์ดผู้จัดการ ---------- */
const JT = ['เช่า','ขาย','ซ่อม/อื่นๆ','ซาก/ปรับปรุง'];          // ลำดับสีคงที่ ไม่เปลี่ยนตามยอด
const jt = t => JT.includes(t) ? t : 'ซ่อม/อื่นๆ';
const mAdd = (ym, n) => { const d = new Date(+ym.slice(0,4), +ym.slice(5,7) - 1 + n, 1); return d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0'); };
const mName = ym => TM[+ym.slice(5,7)-1] + ' ' + String(+ym.slice(0,4)+543).slice(2);
const mEnd = ym => ym + '-' + String(new Date(+ym.slice(0,4), +ym.slice(5,7), 0).getDate()).padStart(2,'0');
const kfmt = v => v >= 1e6 ? (v/1e6).toFixed(1).replace(/\.0$/,'') + 'M' : v >= 1000 ? Math.round(v/1000) + 'k' : String(Math.round(v));
const sumOf = (a, f) => a.reduce((s,x) => s + f(x), 0);
const cv = x => x.qty * x.cost;
const valAt = d => sumOf(balanceAt(d), b => b.left * b.l.cost);
function dl(now, prev, what) {
  if (!prev) return `<small>ไม่มีข้อมูล${what}ให้เทียบ</small>`;
  const p = (now - prev) / prev * 100;
  return `<small class="dl"><b>${p >= 0 ? '▲' : '▼'} ${Math.abs(p).toFixed(p && Math.abs(p) < 10 ? 1 : 0)}%</b> จาก${what} ${baht(prev)}</small>`;
}
function hbars(rows, opt = {}) {
  const mx = Math.max(1, ...rows.map(r => r.v));
  return rows.length ? `<div class="hb">${rows.map(r => `<div class="hr" ${r.code ? `data-item="${esc(r.code)}" tabindex="0"` : ''}><div class="hl">${r.sw ? `<i class="sw s${r.sw}"></i>` : ''}<span>${esc(r.k)}${r.sub ? `<small>${esc(r.sub)}</small>` : ''}</span></div><div class="hv num">${baht(r.v)}${opt.pct ? `<small>${Math.round(r.v / opt.pct * 100)}%</small>` : ''}</div><div class="ht"><i class="${r.sw ? 's' + r.sw : ''}" style="width:${(r.v/mx*100).toFixed(1)}%"></i></div></div>`).join('')}</div>` : '<p class="empty">ไม่มีข้อมูลในช่วงนี้</p>';
}

/* สิ่งที่ต้องจัดการ: คิดจากการใช้ 6 เดือนล่าสุด (ใช้ทั้งหน้าจอและไฟล์ Excel) */
function needs(all, curM) {
  const since = mAdd(curM, -5) + '-01', use6 = {}, last = {};
  for (const x of all) { if (x.move_date >= since) use6[x.item] = (use6[x.item]||0) + x.qty; if (!last[x.item] || x.move_date > last[x.item]) last[x.item] = x.move_date; }
  const reorder = S.items.filter(i => i.active !== false && use6[i.code] && (i.qty <= i.min || i.qty < use6[i.code] / 6))
    .map(i => ({ i, rate: use6[i.code] / 6 })).sort((p, q) => p.i.qty / p.rate - q.i.qty / q.rate || q.rate - p.rate);
  const dead = S.items.filter(i => i.qty > 0 && !(last[i.code] >= since)).sort((p, q) => q.val - p.val);
  const firstH = all.reduce((m, x) => !m || x.move_date < m ? x.move_date : m, null);
  return { since, last, reorder, dead, deadV: sumOf(dead, i => i.val), firstH };
}

function vReports() {
  const all = outs(), t = today(), curM = t.slice(0,7), day = t.slice(8,10);
  const months = [...new Set([curM, ...all.map(x => x.move_date.slice(0,7))])].sort().reverse();
  if (rm !== 'all' && !months.includes(rm)) rm = curM;
  const yr = rm === 'all', isCur = rm === curM, pm = yr ? null : mAdd(rm, -1);
  const a = yr ? all : all.filter(x => x.move_date.startsWith(rm));
  // เดือนปัจจุบันยังไม่จบ → เทียบช่วงวันเดียวกันของเดือนก่อน ไม่ใช่ทั้งเดือน
  const b = yr ? [] : all.filter(x => x.move_date.startsWith(pm) && (!isCur || x.move_date.slice(8,10) <= day));
  const pLabel = yr ? 'ทุกเดือนที่มีข้อมูล' : isCur ? `1–${+day} ${mName(rm)}` : 'ทั้งเดือน ' + mName(rm);
  const prevWhat = isCur ? ` 1–${+day} ${mName(pm)}` : ' ' + mName(pm);
  const cost = sumOf(a, cv), costP = sumOf(b, cv);
  const sold = a.filter(x => x.price), rev = sumOf(sold, x => x.qty * x.price), sc = sumOf(sold, cv);
  const revP = sumOf(b.filter(x => x.price), x => x.qty * x.price);
  const adj = sumOf(S.moves.filter(m => !m.void && m.kind === 'ADJ' && (yr || m.move_date.startsWith(rm))), cv);

  // มูลค่าคงเหลือ: ปลายช่วงที่เลือก เทียบสิ้นเดือนก่อน (เฉพาะเมื่อมียอดยกมาแล้ว)
  const firstOB = S.lots.reduce((m, l) => !m || l.recv_date < m ? l.recv_date : m, null) || t;
  const valOk = yr || isCur || mEnd(rm) >= firstOB, val = yr || isCur ? sumOf(S.items, i => i.val) : valOk ? valAt(mEnd(rm)) : 0;
  const valPDate = yr ? null : mEnd(pm), valP = valPDate && valPDate >= firstOB ? valAt(valPDate) : 0;

  const { since, last, reorder, dead, deadV, firstH } = needs(all, curM);

  // แนวโน้ม 12 เดือน แยกประเภทงาน
  const ms = Array.from({ length: 12 }, (_, k) => mAdd(curM, k - 11)), tr = {};
  for (const m of ms) tr[m] = Object.fromEntries(JT.map(j => [j, 0]));
  for (const x of all) { const m = x.move_date.slice(0,7); if (tr[m]) tr[m][jt(x.job_type)] += cv(x); }
  const tot = m => sumOf(JT, j => tr[m][j]), mx = Math.max(1, ...ms.map(tot));
  const p10 = 10 ** Math.floor(Math.log10(mx / 3)), step = [1, 2, 5, 10].map(s => s * p10).find(s => s >= mx / 3), top = Math.ceil(mx / step) * step;
  const ticks = []; for (let v = 0; v <= top + 1e-6; v += step) ticks.push(v);
  const tipOf = m => `${mName(m)} · รวม ${baht(tot(m))}\n` + JT.filter(j => tr[m][j]).map(j => `${j}  ${baht(tr[m][j])}`).join('\n');

  const byType = JT.map((j, k) => ({ k: j, v: sumOf(a.filter(x => jt(x.job_type) === j), cv), sw: k + 1 })).filter(r => r.v);
  const byTech = group(a, x => x.tech, cv).slice(0, 8).map(([k, v]) => ({ k, v }));
  const topIt = {}; for (const x of a) { const o = topIt[x.item] || (topIt[x.item] = { k: iname(x), code: x.item, v: 0, q: 0 }); o.v += cv(x); o.q += x.qty; }
  const topRows = Object.values(topIt).sort((p, q) => q.v - p.v).slice(0, 8).map(r => ({ ...r, sub: `${r.code} · เบิก ${nf(r.q)} ${S.map[r.code]?.unit || ''}` }));
  const bySrc = {}; for (const i of S.items) bySrc[i.src || 'ไม่ระบุ'] = (bySrc[i.src || 'ไม่ระบุ']||0) + i.val;
  const cover = r => r.i.qty <= 0 ? '<span class="tag out">หมดแล้ว</span>' : `<small>พอใช้ ~${r.i.qty / r.rate < 1 ? Math.max(1, Math.round(r.i.qty / r.rate * 30)) + ' วัน' : (r.i.qty / r.rate).toFixed(1) + ' เดือน'}</small>`;

  view.innerHTML = `<div class="between"><div><h1>ภาพรวมผู้จัดการ</h1><p class="mut" style="margin:0">ช่วง: ${pLabel} · ข้อมูลล่าสุด ${th(all[0]?.move_date || t)}</p></div>
   <div style="display:flex;gap:8px;flex-wrap:wrap"><a class="btn" href="#slip">สรุปใบเบิก →</a><select id="rm" style="width:auto" aria-label="เลือกช่วงเวลา">${months.map(m => `<option value="${m}" ${rm === m ? 'selected' : ''}>${TM[+m.slice(5)-1]} ${+m.slice(0,4)+543}${m === curM ? ' (เดือนนี้)' : ''}</option>`).join('')}<option value="all" ${yr ? 'selected' : ''}>ทั้งหมด</option></select></div></div>

  <div class="figs kpi">
   <div><small>มูลค่าสต็อกคงเหลือ${yr || isCur ? ' (ตอนนี้)' : ' ณ สิ้น ' + mName(rm)}</small><b>${valOk ? baht(val) : '—'}</b>${!valOk ? `<small>เริ่มนับยอดคงเหลือ ${th(firstOB)}</small>` : yr ? `<small>${nf(S.items.filter(i => i.qty > 0).length)} รหัสที่มีของ</small>` : dl(val, valP, 'สิ้น ' + mName(pm))}</div>
   <div><small>ต้นทุนอะไหล่ที่เบิกออก</small><b>${baht(cost)}</b>${yr ? `<small>${nf(a.length)} รายการ</small>` : dl(cost, costP, prevWhat)}</div>
   <div><small>ยอดขายอะไหล่</small><b>${baht(rev)}</b>${yr ? '' : dl(rev, revP, prevWhat)}<small>กำไรขั้นต้น ${baht(rev - sc)}${rev ? ' (' + Math.round((rev - sc) / rev * 100) + '%)' : ''} · คิดจาก ${nf(sold.length)} รายการที่ใส่ราคาขาย</small></div>
   <div class="hot" data-act="goact" style="cursor:pointer"><small>ต้องสั่งซื้อ</small><b>${nf(reorder.length)} <span style="font-size:.55em">รหัส</span></b><small>เงินจมในของไม่เคลื่อนไหว ${baht(deadV)} · ดูรายการ ↓</small></div>
  </div>

  <div class="card">
   <div class="between" style="align-items:flex-start"><div><h2 style="margin-bottom:2px">ต้นทุนอะไหล่ที่เบิกออก รายเดือน</h2><small>12 เดือนล่าสุด แยกตามประเภทงาน · แตะแท่งเพื่อดูเดือนนั้น</small></div>
   <div class="lg">${JT.map((j, k) => `<span><i class="sw s${k+1}"></i>${j}</span>`).join('')}</div></div>
   <div class="trend" role="img" aria-label="กราฟต้นทุนเบิกรายเดือน ดูตัวเลขได้ในตารางด้านล่าง">
    <div class="ty">${ticks.map(v => `<span style="bottom:${v / top * 100}%">${kfmt(v)}</span>`).join('')}</div>
    <div class="tp">${ticks.map(v => `<i class="gl" style="bottom:${v / top * 100}%"></i>`).join('')}
     ${ms.map(m => `<button class="tc ${m === rm ? 'on' : ''}" data-act="mon" data-v="${m}" data-tip="${esc(tipOf(m))}" aria-label="${esc(tipOf(m))}"><span class="tt num">${m === rm && tot(m) ? kfmt(tot(m)) : ''}</span><span class="stk" style="height:${(tot(m) / top * 100).toFixed(2)}%">${JT.map((j, k) => tr[m][j] ? `<i class="s${k+1}" style="flex:${tr[m][j]} 0 0"></i>` : '').join('')}</span></button>`).join('')}</div>
    <div class="tx">${ms.map(m => `<span class="${m === rm ? 'on' : ''}">${TM[+m.slice(5)-1]}</span>`).join('')}</div>
   </div>
   <details class="tbl"><summary>ดูเป็นตาราง</summary><div style="overflow-x:auto"><table><thead><tr><th>เดือน</th>${JT.map(j => `<th>${j}</th>`).join('')}<th>รวม</th></tr></thead><tbody>${ms.map(m => `<tr><td>${mName(m)}</td>${JT.map(j => `<td class="num">${baht(tr[m][j])}</td>`).join('')}<td class="num"><b>${baht(tot(m))}</b></td></tr>`).join('')}</tbody></table></div></details>
  </div>

  <div class="grid g2" id="act">
   <div class="card"><div class="between"><h2>ต้องสั่งซื้อ</h2><small>${nf(reorder.length)} รหัส</small></div>
    <p class="note" style="margin:-6px 0 10px">ของที่เบิกใน 6 เดือนล่าสุด แล้วเหลือไม่ถึงจุดสั่งซื้อ หรือไม่พอใช้อีก 1 เดือน เรียงจากของที่จะหมดก่อน</p>
    <div class="list">${reorder.slice(0, 10).map(r => `<div class="row" tabindex="0" data-item="${esc(r.i.code)}"><div><b>${esc(r.i.name)}</b><br><small>${esc(r.i.code)} · ใช้เฉลี่ย ${nf(+r.rate.toFixed(1))} ${esc(r.i.unit)}/เดือน</small></div><div class="r"><b class="num">${nf(r.i.qty)}</b> <small>${esc(r.i.unit)}</small><br>${cover(r)}</div></div>`).join('') || '<p class="empty">ไม่มีของที่ต้องสั่ง</p>'}</div>
    ${reorder.length > 10 ? `<p class="note">และอีก ${reorder.length - 10} รหัส ดูทั้งหมดที่หน้าสต็อก</p>` : ''}</div>
   <div class="card"><div class="between"><h2>ของไม่เคลื่อนไหว (เงินจม)</h2><small>${baht(deadV)}</small></div>
    <p class="note" style="margin:-6px 0 10px">มีของแต่ไม่ได้เบิกเลยตั้งแต่ ${th(since)} · ${nf(dead.length)} รหัส เรียงตามมูลค่า</p>
    <div class="list">${dead.slice(0, 10).map(i => `<div class="row" tabindex="0" data-item="${esc(i.code)}"><div><b>${esc(i.name)}</b><br><small>${esc(i.code)} · ${last[i.code] ? 'เบิกล่าสุด ' + th(last[i.code]) : 'ไม่มีการเบิกตั้งแต่ ' + th(firstH)}</small></div><div class="r"><b class="num">${baht(i.val)}</b><br><small>${nf(i.qty)} ${esc(i.unit)}</small></div></div>`).join('') || '<p class="empty">ไม่มี</p>'}</div>
    ${dead.length > 10 ? `<p class="note">และอีก ${dead.length - 10} รหัส รวมอยู่ในไฟล์ Excel</p>` : ''}</div>
  </div>

  <h2 style="margin:28px 0 12px">รายละเอียดช่วง ${pLabel}</h2>
  <div class="grid g3">
   <div class="card"><h2>ตามประเภทงาน</h2>${hbars(byType, { pct: cost })}${adj ? `<p class="note">ตัดสต็อก/ชำรุด/สูญหาย ${baht(adj)} (ไม่รวมในยอดข้างบน)</p>` : ''}</div>
   <div class="card"><h2>ตามผู้เบิก</h2>${hbars(byTech, { pct: cost })}</div>
   <div class="card"><h2>อะไหล่ที่ใช้ต้นทุนสูงสุด</h2>${hbars(topRows)}</div>
  </div>
  <div class="grid g2">
   <div class="card"><h2>มูลค่าคงเหลือตามแหล่งที่มา</h2>${hbars(Object.entries(bySrc).sort((p, q) => q[1] - p[1]).map(([k, v]) => ({ k, v })), { pct: sumOf(S.items, i => i.val) })}</div>
  </div>`;
}

/* ---------- สรุปใบเบิก รายเดือน / รายปี ---------- */
let sp = today().slice(0,7);
const spName = p => p.length === 4 ? 'ทั้งปี ' + (+p + 543) : TM[+p.slice(5)-1] + ' ' + (+p.slice(0,4) + 543);
function slipRows(p) { return outs().filter(x => x.move_date.startsWith(p)).sort((a, b) => a.move_date < b.move_date ? -1 : a.move_date > b.move_date ? 1 : String(a.doc).localeCompare(String(b.doc)) || (+a.id||0) - (+b.id||0)); }
function slipTable(rows, p) {
  const tr = x => `<tr><td>${th(x.move_date)}<br><small>${esc(x.pending ? 'รอซิงก์' : x.doc)}</small></td><td>${esc(x.to_txt)}<br><small>${esc(x.job_type || '')}</small></td><td>${esc(x.item)}<br><small>${esc(x.lot || '')}</small></td><td>${esc(iname(x))}</td><td class="num">${nf(x.qty)}</td><td class="num">${nf(x.cost)}</td><td class="num">${nf(+(x.qty * x.cost).toFixed(2))}</td><td>${esc(x.tech || '')}</td><td class="num">${x.price ? nf(x.price) : ''}</td></tr>`;
  const foot = (lb, a) => `<tr class="sub"><td colspan="4">${lb} · ${nf(a.length)} รายการ</td><td class="num">${nf(sumOf(a, x => x.qty))}</td><td></td><td class="num">${nf(+sumOf(a, cv).toFixed(2))}</td><td></td><td class="num">${nf(sumOf(a, x => x.price ? x.qty * x.price : 0))}</td></tr>`;
  let body = '';
  if (p.length === 4) { // รายปี: แบ่งตามเดือน มียอดรวมทุกเดือน
    const by = {}; for (const x of rows) (by[x.move_date.slice(0,7)] ||= []).push(x);
    for (const m of Object.keys(by).sort()) body += `<tr class="mh"><td colspan="9">${spName(m)}</td></tr>` + by[m].map(tr).join('') + foot('รวม ' + spName(m), by[m]);
  } else body = rows.map(tr).join('');
  return `<table class="slip"><thead><tr><th>วันที่ / เลขที่</th><th>ลูกค้า / งาน</th><th>รหัส / ล็อต</th><th>ชื่ออะไหล่</th><th>จำนวน</th><th>ทุน/หน่วย</th><th>รวมทุน</th><th>ช่าง</th><th>ราคาขาย</th></tr></thead><tbody>${body || '<tr><td colspan="9" class="empty">ไม่มีรายการเบิกในช่วงนี้</td></tr>'}</tbody>${rows.length ? `<tfoot>${foot('รวมทั้งสิ้น', rows)}</tfoot>` : ''}</table>`;
}
/* ---------- เข้า–ออก–คงเหลือ ต่อรหัส ในช่วงที่เลือก ---------- */
let stab = 'out', sflt = 'move';
const isoD = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const dayBefore = s => { const d = new Date(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)); d.setDate(d.getDate() - 1); return isoD(d); };
function balBy(date) { const o = {}; for (const { l, left } of balanceAt(date)) { const x = o[l.item] || (o[l.item] = { q:0, v:0 }); x.q += left; x.v += left * l.cost; } return o; }
function flowData(p, cap = today()) {
  const s = p.length === 4 ? p + '-01-01' : p + '-01', e0 = p.length === 4 ? p + '-12-31' : mEnd(p), e = e0 < cap ? e0 : cap;
  const firstOB = S.lots.reduce((m, l) => !m || l.recv_date < m ? l.recv_date : m, null) || s;
  const R = {}, row = k => R[k] || (R[k] = { code:k, oq:0, ov:0, iq:0, iv:0, uq:0, uv:0, aq:0, av:0, cq:0, cv:0 });
  for (const [k, x] of Object.entries(balBy(dayBefore(s)))) Object.assign(row(k), { oq:x.q, ov:x.v });
  for (const [k, x] of Object.entries(balBy(e))) Object.assign(row(k), { cq:x.q, cv:x.v });
  for (const m of S.moves) {
    if (m.void || m.move_date < s || m.move_date > e) continue;
    const v = m.qty * m.cost;
    if (m.kind === 'IN' || m.kind === 'OB') { if (!m.pending) { const r = row(m.item); r.iq += m.qty; r.iv += v; } }
    else if (m.kind === 'OUT' || m.kind === 'HIST') { const r = row(m.item); r.uq += m.qty; r.uv += v; }
    else if (m.kind === 'ADJ') { const r = row(m.item); r.aq += m.qty; r.av += v; }
  }
  const rows = Object.values(R).sort((a, b) => a.code < b.code ? -1 : 1);
  const T = k => sumOf(rows, r => r[k]);
  return { s, e, firstOB, partial: s <= firstOB, rows, tot: { ov:T('ov'), iv:T('iv'), uv:T('uv'), av:T('av'), cv:T('cv'), oq:T('oq'), iq:T('iq'), uq:T('uq'), aq:T('aq'), cq:T('cq') } };
}
function flowTable(F, rows) {
  const n = v => v ? nf(+v.toFixed(2)) : '<span class="mut">–</span>';
  const tr = r => { const i = S.map[r.code]; return `<tr data-item="${esc(r.code)}" style="cursor:pointer"><td><b style="font-weight:500">${esc(i?.name || r.code)}</b><br><small>${esc(r.code)} · ${esc(i?.unit || '')}</small></td><td class="num">${n(r.oq)}</td><td class="num plus">${r.iq ? '+' + nf(r.iq) : n(0)}</td><td class="num minus">${r.uq ? '−' + nf(r.uq) : n(0)}</td><td class="num minus">${r.aq ? '−' + nf(r.aq) : n(0)}</td><td class="num"><b>${nf(r.cq)}</b></td><td class="num">${nf(+r.cv.toFixed(2))}</td></tr>`; };
  const t = F.tot;
  return `<table class="slip flow"><thead><tr><th>อะไหล่</th><th>ยกมา</th><th>รับเข้า</th><th>เบิกออก</th><th>ปรับ/ตัด</th><th>คงเหลือ</th><th>มูลค่าคงเหลือ</th></tr></thead>
   <tbody>${rows.map(tr).join('') || '<tr><td colspan="7" class="empty">ไม่มีรายการ</td></tr>'}</tbody>
   <tfoot><tr><td>รวม ${nf(rows.length)} รหัส<br><small>มูลค่า (บาท)</small></td><td class="num">${nf(t.oq)}<br><small>${nf(+t.ov.toFixed(2))}</small></td><td class="num">+${nf(t.iq)}<br><small>${nf(+t.iv.toFixed(2))}</small></td><td class="num">−${nf(t.uq)}<br><small>${nf(+t.uv.toFixed(2))}</small></td><td class="num">−${nf(t.aq)}<br><small>${nf(+t.av.toFixed(2))}</small></td><td class="num">${nf(t.cq)}</td><td class="num">${nf(+t.cv.toFixed(2))}</td></tr></tfoot></table>`;
}
const flowRows = F => F.rows.filter(r => sflt === 'all' ? true : sflt === 'left' ? r.cq > 0 : (r.iq || r.uq || r.aq));
const flowNote = F => F.partial ? `<p class="note">ระบบเริ่มนับยอดคงเหลือตั้งแต่ ${th(F.firstOB)} (ยอดยกมาจาก Excel นับเป็น "รับเข้า") ช่วงก่อนหน้านั้นมีเฉพาะรายการเบิกจาก Excel ยอดยกมา + รับ − เบิก จึงอาจไม่เท่ากับคงเหลือ</p>` : '';

function vSlip() {
  const all = outs(), curM = today().slice(0,7);
  const ms = [...new Set([curM, ...all.map(x => x.move_date.slice(0,7))])].sort().reverse(), ys = [...new Set(ms.map(m => m.slice(0,4)))];
  const head = `<div class="between"><div><h1>สรุปประจำ${sp.length === 4 ? 'ปี' : 'เดือน'}</h1><p class="mut" style="margin:0">${spName(sp)} · อะไหล่ในสต็อก</p></div>
   <div style="display:flex;gap:8px;flex-wrap:wrap"><select id="sp" style="width:auto" aria-label="เลือกเดือนหรือปี"><optgroup label="รายเดือน">${ms.map(m => `<option value="${m}" ${sp === m ? 'selected' : ''}>${spName(m)}</option>`).join('')}</optgroup><optgroup label="รายปี">${ys.map(y => `<option value="${y}" ${sp === y ? 'selected' : ''}>${spName(y)}</option>`).join('')}</optgroup></select>
   <button data-act="slipPrint">พิมพ์</button><button class="ink" data-act="slipXlsx">ดาวน์โหลด Excel</button></div></div>
   <div class="chips tabs" role="tablist"><button data-st="out" class="${stab === 'out' ? 'on' : ''}" role="tab">รายการเบิก</button><button data-st="flow" class="${stab === 'flow' ? 'on' : ''}" role="tab">เข้า – ออก – คงเหลือ</button></div>`;
  if (stab === 'flow') {
    const F = flowData(sp), t = F.tot, rows = flowRows(F);
    view.innerHTML = head + `<div class="figs flowfig"><div><small>ยกมา ${th(dayBefore(F.s))}</small><b>${baht(t.ov)}</b></div><div><small>+ รับเข้า</small><b class="plus">${baht(t.iv)}</b><small>${nf(t.iq)} หน่วย</small></div><div><small>− เบิกออก</small><b class="minus">${baht(t.uv)}</b><small>${nf(t.uq)} หน่วย</small></div><div><small>− ปรับ/ตัด</small><b>${baht(t.av)}</b><small>${nf(t.aq)} หน่วย</small></div><div class="hot"><small>= คงเหลือ ${th(F.e)}</small><b>${baht(t.cv)}</b><small>${nf(t.cq)} หน่วย</small></div></div>
     <div class="chips" style="margin-bottom:10px">${[['move','เฉพาะที่มีเข้า/ออก'],['left','มีของเหลือ'],['all','ทั้งหมด']].map(x => `<button data-sf="${x[0]}" class="${sflt === x[0] ? 'on' : ''}">${x[1]}</button>`).join('')}</div>
     <div class="card" style="padding:0;overflow-x:auto">${flowTable(F, rows)}</div>${flowNote(F)}`;
    return;
  }
  const rows = slipRows(sp), cost = sumOf(rows, cv), rev = sumOf(rows, x => x.price ? x.qty * x.price : 0);
  view.innerHTML = head + `<div class="figs"><div><small>จำนวนรายการ</small><b>${nf(rows.length)}</b></div><div><small>รวมต้นทุน</small><b>${baht(cost, 2)}</b></div><div><small>รวมราคาขาย</small><b>${baht(rev)}</b><small>${nf(rows.filter(x => x.price).length)} รายการที่ใส่ราคา</small></div></div>
  <div class="card" style="padding:0;overflow-x:auto">${slipTable(rows, sp)}</div>
  <p class="note">ไฟล์ Excel มีแผ่น "แดชบอร์ด" สรุปภาพรวมพร้อมกราฟ สำหรับนำเสนอผู้จัดการ</p>`;
}
function slipPrint() {
  let body;
  if (stab === 'flow') { const F = flowData(sp); body = `<h2>สรุปเข้า – ออก – คงเหลือ อะไหล่</h2><p>ประจำ ${spName(sp)} · ${th(F.s)} ถึง ${th(F.e)} · พิมพ์วันที่ ${th(today())}</p>${flowTable(F, flowRows(F))}${flowNote(F)}`; }
  else body = `<h2>สรุปใบเบิกอะไหล่ (ในสต็อก)</h2><p>ประจำ ${spName(sp)} · พิมพ์วันที่ ${th(today())}</p>${slipTable(slipRows(sp), sp)}`;
  $('#print').innerHTML = `<div class="slipdoc">${body}</div>`;
  setTimeout(() => window.print(), 50);
}
/* ยอด ณ วันที่ใดก็ได้ = จำนวนรับ − ที่ออกไปจนถึงวันนั้น */
function balanceAt(date) {
  const take = {};
  for (const m of S.moves) if (!m.void && (m.kind === 'OUT' || m.kind === 'ADJ') && m.move_date <= date && m.lot) take[m.lot] = (take[m.lot]||0) + m.qty;
  return S.lots.filter(l => l.recv_date <= date && !l.pending).map(l => { const voided = S.moves.some(m => m.lot === l.id && m.kind === 'IN' && m.void); return { l, left: voided ? 0 : l.qty - (take[l.id]||0) }; }).filter(x => x.left > 0);
}
let xlsxP = null;
const loadScript = src => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.appendChild(s); });

/* ---------- ไฟล์ Excel พร้อมนำเสนอ (โหลดตัวสร้างเฉพาะตอนกดดาวน์โหลด) ---------- */
const XF = 'Tahoma', XC = { ink:'FF06222E', pink:'FFFF2E7E', soft:'FFEEF8FB', zebra:'FFF6FBFD', line:'FFBCDCE8', mut:'FF3F6170', white:'FFFFFFFF' };
const SER = ['#257de0', '#f47230', '#00b894', '#f2a600'], SERX = SER.map(h => 'FF' + h.slice(1).toUpperCase());
const xfill = a => ({ type:'pattern', pattern:'solid', fgColor:{ argb:a } });
const xthin = { style:'thin', color:{ argb:XC.line } };
const M0 = '#,##0', M2 = '#,##0.00', Q = '#,##0.##';
const xbar = (v, mx, n = 12) => v > 0 ? '█'.repeat(Math.max(1, Math.round(v / (mx || 1) * n))) : '';

function xHead(ws, title, sub, cols) {
  ws.mergeCells(1, 1, 1, cols); ws.mergeCells(2, 1, 2, cols);
  const t = ws.getCell(1, 1); t.value = title; t.font = { name:XF, size:16, bold:true, color:{ argb:XC.white } }; t.fill = xfill(XC.ink); t.alignment = { vertical:'middle', indent:1 };
  ws.getRow(1).height = 32;
  const s = ws.getCell(2, 1); s.value = sub; s.font = { name:XF, size:10, color:{ argb:XC.mut } }; s.alignment = { indent:1 };
}
function xSection(ws, r, text, cols) {
  ws.mergeCells(r, 1, r, cols);
  const c = ws.getCell(r, 1); c.value = text; c.font = { name:XF, size:12, bold:true, color:{ argb:XC.ink } };
  c.border = { bottom:{ style:'medium', color:{ argb:XC.pink } } }; ws.getRow(r).height = 22;
  return r + 1;
}
// เขียนตาราง: หัวตารางสีเข้ม แถวสลับสี เส้นบาง คืนค่าแถวถัดไป
function xTable(ws, r, head, rows, fm = [], o = {}) {
  head.forEach((h, i) => { const x = ws.getCell(r, 1 + i); x.value = h; x.font = { name:XF, size:10, bold:true, color:{ argb:XC.white } }; x.fill = xfill(XC.ink); x.alignment = { vertical:'middle', horizontal: fm[i] ? 'right' : 'left', wrapText:true }; });
  ws.getRow(r).height = 20;
  rows.forEach((row, k) => row.forEach((v, i) => {
    const x = ws.getCell(r + 1 + k, 1 + i); x.value = v ?? null;
    x.font = { name:XF, size:10, ...(o.color?.[i] ? { color:{ argb:o.color[i] } } : {}), ...(o.bold?.[i] ? { bold:true } : {}) };
    if (fm[i]) x.numFmt = fm[i];
    x.alignment = { vertical:'top', wrapText: !!o.wrap?.[i] };
    x.border = { bottom:xthin }; if (k % 2) x.fill = xfill(XC.zebra);
  }));
  return r + 1 + rows.length;
}
function xTotal(ws, r, from, to, label, sumCols, cols) {
  for (let i = 1; i <= cols; i++) { const x = ws.getCell(r, i); x.fill = xfill(XC.soft); x.font = { name:XF, size:10, bold:true }; x.border = { top:{ style:'medium', color:{ argb:XC.ink } } }; }
  ws.getCell(r, 1).value = label;
  for (const [c, fmt, res] of sumCols) { const L = ws.getColumn(c).letter, x = ws.getCell(r, c); x.value = { formula:`SUBTOTAL(109,${L}${from}:${L}${to})`, result:res }; x.numFmt = fmt; }
}
function xSheet(wb, name, widths, landscape) {
  const ws = wb.addWorksheet(name, { views:[{ showGridLines:false }], pageSetup:{ paperSize:9, orientation: landscape ? 'landscape' : 'portrait', fitToPage:true, fitToWidth:1, fitToHeight:0, margins:{ left:0.4, right:0.4, top:0.5, bottom:0.5, header:0.2, footer:0.2 } } });
  widths.forEach((w, i) => ws.getColumn(i + 1).width = w);
  ws.headerFooter.oddFooter = '&L&8' + name + '&R&8หน้า &P / &N';
  return ws;
}

// กราฟแท่งซ้อน 12 เดือน วาดเป็นรูปเพื่อแปะในแผ่นแดชบอร์ด
function chartPng(ms, tr, sel) {
  const W = 1000, H = 360, k = 2, c = document.createElement('canvas'); c.width = W * k; c.height = H * k;
  const g = c.getContext('2d'); g.scale(k, k); g.fillStyle = '#fff'; g.fillRect(0, 0, W, H);
  const font = '"IBM Plex Sans Thai", Tahoma, sans-serif', L = 58, R = 12, T = 48, B = 34, pw = W - L - R, ph = H - T - B;
  const tot = m => sumOf(JT, j => tr[m][j]), mx = Math.max(1, ...ms.map(tot));
  const p10 = 10 ** Math.floor(Math.log10(mx / 3)), step = [1, 2, 5, 10].map(s => s * p10).find(s => s >= mx / 3), top = Math.ceil(mx / step) * step;
  g.font = `13px ${font}`; g.textBaseline = 'middle'; let x = L;
  JT.forEach((j, i) => { g.fillStyle = SER[i]; g.fillRect(x, 14, 12, 12); g.fillStyle = '#3f6170'; g.fillText(j, x + 18, 21); x += g.measureText(j).width + 42; });
  g.font = `12px ${font}`; g.textAlign = 'right';
  for (let v = 0; v <= top + 1e-6; v += step) { const y = T + ph - v / top * ph; g.strokeStyle = v ? '#e3eff4' : '#9fbfcc'; g.lineWidth = 1; g.beginPath(); g.moveTo(L, Math.round(y) + .5); g.lineTo(W - R, Math.round(y) + .5); g.stroke(); g.fillStyle = '#3f6170'; g.fillText(kfmt(v), L - 8, y); }
  const slot = pw / ms.length, bw = Math.min(48, slot * .62);
  g.textAlign = 'center';
  ms.forEach((m, i) => {
    const cx = L + slot * i + slot / 2; let y = T + ph;
    JT.forEach((j, s) => { const v = tr[m][j]; if (!v) return; const h = v / top * ph; g.fillStyle = SER[s]; g.fillRect(cx - bw / 2, y - h, bw, Math.max(.5, h - 2)); y -= h; });
    if (tot(m)) { g.fillStyle = '#06222e'; g.font = `600 12px ${font}`; g.fillText(kfmt(tot(m)), cx, y - 10); }
    g.fillStyle = m === sel ? '#ff2e7e' : '#3f6170'; g.font = `${m === sel ? '700 ' : ''}12px ${font}`; g.fillText(TM[+m.slice(5) - 1] + ' ' + m.slice(2, 4).replace(/^\d\d$/, String(+m.slice(0, 4) + 543).slice(2)), cx, T + ph + 18);
  });
  return c.toDataURL('image/png');
}

function dashSheet(wb, all, d) {
  const ws = xSheet(wb, 'แดชบอร์ด', [30, 13, 13, 13, 13, 14, 16, 12]);
  const ym = d.slice(0, 7), day = d.slice(8, 10), pm = mAdd(ym, -1), full = d >= mEnd(ym);
  const a = all.filter(x => x.move_date.startsWith(ym)), b = all.filter(x => x.move_date.startsWith(pm) && (full || x.move_date.slice(8, 10) <= day));
  const span = full ? 'ทั้งเดือน ' + mName(ym) : `1–${+day} ${mName(ym)}`, spanP = full ? mName(pm) : `1–${+day} ${mName(pm)}`;
  const firstOB = S.lots.reduce((m, l) => !m || l.recv_date < m ? l.recv_date : m, null) || d;
  const val = d >= today() ? sumOf(S.items, i => i.val) : valAt(d), valP = mEnd(pm) >= firstOB ? valAt(mEnd(pm)) : 0;
  const cost = sumOf(a, cv), costP = sumOf(b, cv), sold = a.filter(x => x.price), rev = sumOf(sold, x => x.qty * x.price), sc = sumOf(sold, cv), revP = sumOf(b.filter(x => x.price), x => x.qty * x.price);
  const { since, last, reorder, dead, deadV, firstH } = needs(all, today().slice(0, 7));
  const dtx = (n, p, w) => p ? `${n >= p ? '▲' : '▼'} ${Math.abs((n - p) / p * 100).toFixed(1)}% จาก${w} (${baht(p)})` : 'ไม่มีข้อมูลเดือนก่อนให้เทียบ';

  xHead(ws, 'รายงานสต็อกอะไหล่ · ภาพรวมผู้จัดการ', `ข้อมูล ณ ${th(d)} · ช่วงที่สรุป: ${span} · สร้างเมื่อ ${th(today())} ${new Date().toTimeString().slice(0, 5)} น.`, 8);
  // การ์ดตัวเลขหลัก 4 ใบ (ใบละ 2 คอลัมน์)
  const cards = [
    ['มูลค่าสต็อกคงเหลือ', val, dtx(val, valP, 'สิ้น ' + mName(pm)), false],
    ['ต้นทุนอะไหล่ที่เบิกออก', cost, dtx(cost, costP, ' ' + spanP), false],
    ['ยอดขายอะไหล่', rev, `กำไรขั้นต้น ${baht(rev - sc)} · จาก ${sold.length} รายการที่ใส่ราคา`, false],
    ['ต้องสั่งซื้อ (รหัส)', reorder.length, `เงินจมในของไม่เคลื่อนไหว ${baht(deadV)}`, true]];
  cards.forEach(([lb, v, sub, hot], i) => {
    const c = 1 + i * 2;
    // คอลัมน์ A กว้างกว่า การ์ดแรกจึงใช้ A:B ใบอื่นใช้ C:D, E:F, G:H
    for (const [r, val2, f] of [[4, lb, { size:9, color:{ argb:XC.mut } }], [5, v, { size:18, bold:true, color:{ argb: hot ? XC.pink : XC.ink } }], [6, sub, { size:8, color:{ argb:XC.ink } }]]) {
      ws.mergeCells(r, c, r, c + 1); const x = ws.getCell(r, c); x.value = val2; x.font = { name:XF, ...f }; x.fill = xfill(XC.soft); x.alignment = { vertical:'middle', indent:1, wrapText: r === 6 };
      if (r === 5 && typeof v === 'number') x.numFmt = hot ? M0 : '"฿"#,##0';
    }
  });
  ws.getRow(5).height = 30; ws.getRow(6).height = 30;

  // กราฟ 12 เดือน
  let r = xSection(ws, 8, 'ต้นทุนอะไหล่ที่เบิกออก รายเดือน (12 เดือนล่าสุด แยกตามประเภทงาน)', 8);
  const ms = Array.from({ length:12 }, (_, k) => mAdd(ym, k - 11)), tr = {};
  for (const m of ms) tr[m] = Object.fromEntries(JT.map(j => [j, 0]));
  for (const x of all) { const m = x.move_date.slice(0, 7); if (tr[m]) tr[m][jt(x.job_type)] += cv(x); }
  const img = wb.addImage({ base64: chartPng(ms, tr, ym), extension:'png' });
  ws.addImage(img, { tl:{ col:0, row:r - 1 + .2 }, ext:{ width:800, height:288 } });
  r += 20;
  const tot = m => sumOf(JT, j => tr[m][j]), mxT = Math.max(...ms.map(tot));
  r = xTable(ws, r, ['เดือน', ...JT, 'รวม', ''], ms.map(m => [mName(m), ...JT.map(j => +tr[m][j].toFixed(2)), +tot(m).toFixed(2), xbar(tot(m), mxT)]),
    ['', M0, M0, M0, M0, M0, ''], { bold:[false, false, false, false, false, true], color:[null, null, null, null, null, null, XC.pink] });

  // ต้องสั่งซื้อ
  r = xSection(ws, r + 1, `ต้องสั่งซื้อ · ${reorder.length} รหัส (เบิกใน 6 เดือนล่าสุด แล้วเหลือไม่ถึงจุดสั่งซื้อ หรือไม่พอใช้อีก 1 เดือน)`, 8);
  r = xTable(ws, r, ['ชื่ออะไหล่', 'รหัส', 'คงเหลือ', 'หน่วย', 'ใช้เฉลี่ย/เดือน', 'พอใช้ (เดือน)', 'สถานะ', ''],
    reorder.map(x => [x.i.name, x.i.code, x.i.qty, x.i.unit, +x.rate.toFixed(1), +(x.i.qty / x.rate).toFixed(1), x.i.qty <= 0 ? 'หมดแล้ว' : 'ใกล้หมด', '']),
    ['', '', Q, '', Q, '0.0', ''], { wrap:[true], color:[null, null, null, null, null, null, XC.pink] });
  if (!reorder.length) ws.getCell(r++, 1).value = 'ไม่มีของที่ต้องสั่ง';

  // เงินจม
  const mxD = dead[0]?.val || 1;
  r = xSection(ws, r + 1, `ของไม่เคลื่อนไหว (เงินจม) · ${dead.length} รหัส · รวม ${baht(deadV)} (ไม่ได้เบิกเลยตั้งแต่ ${th(since)})`, 8);
  r = xTable(ws, r, ['ชื่ออะไหล่', 'รหัส', 'คงเหลือ', 'หน่วย', 'มูลค่า', 'เบิกล่าสุด', '', ''],
    dead.slice(0, 20).map(i => [i.name, i.code, i.qty, i.unit, +i.val.toFixed(2), last[i.code] ? th(last[i.code]) : 'ไม่มีตั้งแต่ ' + th(firstH), xbar(i.val, mxD, 10), '']),
    ['', '', Q, '', M0, '', ''], { wrap:[true], color:[null, null, null, null, null, null, SERX[0]] });
  if (dead.length > 20) { ws.getCell(r, 1).value = `และอีก ${dead.length - 20} รหัส ดูได้ในแผ่น "คงเหลือรายรหัส"`; ws.getCell(r, 1).font = { name:XF, size:9, italic:true, color:{ argb:XC.mut } }; r++; }

  // รายละเอียดเดือนนี้
  const brk = (title, rows) => {
    const mx = Math.max(1, ...rows.map(x => x[1]));
    r = xSection(ws, r + 1, title, 8);
    r = xTable(ws, r, ['รายการ', 'ต้นทุน', '% ของยอด', '', '', '', '', ''], rows.map(([k, v, s]) => [k, +v.toFixed(2), cost ? v / cost : 0, xbar(v, mx, 14), '', '', '', '']),
      ['', M0, '0%', ''], { wrap:[true], color:[null, null, null, XC.ink] });
    rows.forEach((row, i) => { if (row[2] != null) ws.getCell(r - rows.length + i, 4).font = { name:XF, size:10, color:{ argb:SERX[row[2]] } }; });
  };
  brk(`ต้นทุนเบิก ${span} · ตามประเภทงาน`, JT.map((j, k) => [j, sumOf(a.filter(x => jt(x.job_type) === j), cv), k]).filter(x => x[1]));
  brk(`ต้นทุนเบิก ${span} · ตามผู้เบิก`, group(a, x => x.tech, cv).slice(0, 10));
  const ti = {}; for (const x of a) { const o = ti[x.item] || (ti[x.item] = [iname(x) + ' (' + x.item + ')', 0]); o[1] += cv(x); }
  brk(`ต้นทุนเบิก ${span} · อะไหล่ที่ใช้ต้นทุนสูงสุด 10 อันดับ`, Object.values(ti).sort((p, q) => q[1] - p[1]).slice(0, 10));
  r = xSection(ws, r + 1, 'หมายเหตุ', 8);
  for (const n of ['ต้นทุน = จำนวน × ราคาทุนของล็อตที่ตัดจริง (เข้าก่อนออกก่อน)', 'กำไรขั้นต้นคิดเฉพาะรายการที่บันทึกราคาขาย', `การเทียบเดือนก่อนใช้ช่วงวันเดียวกัน (${spanP})`, 'รายการ "ต้องสั่งซื้อ" และ "เงินจม" คิดจากยอดคงเหลือปัจจุบัน'])
    { ws.mergeCells(r, 1, r, 8); const x = ws.getCell(r++, 1); x.value = '• ' + n; x.font = { name:XF, size:9, color:{ argb:XC.mut } }; }
  ws.pageSetup.printArea = `A1:H${r}`;
}

function slipSheet(wb, rows, p, d) {
  const ws = xSheet(wb, 'สรุปใบเบิก', [6, 11, 13, 30, 12, 10, 14, 30, 8, 7, 11, 12, 11, 11, 12, 22], true);
  xHead(ws, 'สรุปใบเบิกอะไหล่ (ในสต็อก)', `ประจำ ${spName(p)} · ข้อมูลถึง ${th(d)} · ${rows.length} รายการ`, 16);
  const r0 = 4;
  const end = xTable(ws, r0, ['ลำดับ', 'วันที่', 'เลขที่เอกสาร', 'ลูกค้า / งาน', 'ประเภทงาน', 'รหัส', 'ล็อต', 'ชื่ออะไหล่', 'จำนวน', 'หน่วย', 'ทุน/หน่วย', 'รวมทุน', 'ช่าง', 'ราคาขาย/หน่วย', 'รวมราคาขาย', 'หมายเหตุ'],
    rows.map((x, k) => [k + 1, th(x.move_date), x.doc, x.to_txt, x.job_type, x.item, x.lot, iname(x), x.qty, S.map[x.item]?.unit || '', x.cost, +(x.qty * x.cost).toFixed(2), x.tech, x.price, x.price ? +(x.qty * x.price).toFixed(2) : null, x.note]),
    ['0', '', '', '', '', '', '', '', Q, '', M2, M2, '', M0, M0, ''], { wrap:[false, false, false, true, false, false, false, true] });
  if (rows.length) {
    xTotal(ws, end, r0 + 1, end - 1, 'รวมทั้งสิ้น', [[9, Q, sumOf(rows, x => x.qty)], [12, M2, sumOf(rows, cv)], [15, M0, sumOf(rows, x => x.price ? x.qty * x.price : 0)]], 16);
    ws.autoFilter = { from:{ row:r0, column:1 }, to:{ row:end - 1, column:16 } };
  }
  ws.views = [{ state:'frozen', ySplit:r0, showGridLines:false }];
  ws.pageSetup.printTitlesRow = `${r0}:${r0}`;
}

function flowSheet(wb, p, d) {
  const F = flowData(p, d), rows = F.rows.filter(r => r.oq || r.iq || r.uq || r.aq || r.cq);
  const ws = xSheet(wb, 'เข้า-ออก-คงเหลือ', [12, 36, 8, 10, 13, 10, 13, 10, 13, 9, 11, 10, 14], true);
  xHead(ws, 'สรุปเข้า – ออก – คงเหลือ อะไหล่', `ประจำ ${spName(p)} · ${th(F.s)} ถึง ${th(F.e)} · ยกมา + รับเข้า − เบิกออก − ปรับ/ตัด = คงเหลือ`, 13);
  // หัวตาราง 2 ชั้น
  const g = [['ยกมา', 4], ['รับเข้า', 6], ['เบิกออก', 8], ['ปรับ/ตัด', 10], ['คงเหลือ', 12]];
  for (const [t, c] of g) { ws.mergeCells(4, c, 4, c + 1); const x = ws.getCell(4, c); x.value = t; x.font = { name:XF, size:10, bold:true, color:{ argb:XC.white } }; x.fill = xfill(XC.ink); x.alignment = { horizontal:'center' }; }
  for (let c = 1; c <= 3; c++) { ws.mergeCells(4, c, 5, c); }
  const end = xTable(ws, 5, ['รหัส', 'ชื่ออะไหล่', 'หน่วย', 'จำนวน', 'มูลค่า', 'จำนวน', 'มูลค่า', 'จำนวน', 'มูลค่า', 'จำนวน', 'มูลค่า', 'จำนวน', 'มูลค่า'],
    rows.map(r => [r.code, S.map[r.code]?.name || r.code, S.map[r.code]?.unit || '', r.oq, +r.ov.toFixed(2), r.iq, +r.iv.toFixed(2), r.uq, +r.uv.toFixed(2), r.aq, +r.av.toFixed(2), r.cq, +r.cv.toFixed(2)]),
    ['', '', '', Q, M2, Q, M2, Q, M2, Q, M2, Q, M2], { wrap:[false, true], bold:[false, false, false, false, false, false, false, false, false, false, false, true, true] });
  ['รหัส', 'ชื่ออะไหล่', 'หน่วย'].forEach((t, i) => { ws.getCell(4, i + 1).value = t; ws.getCell(4, i + 1).alignment = { vertical:'middle' }; });
  const T = F.tot;
  xTotal(ws, end, 6, end - 1, 'รวม', [[4, Q, T.oq], [5, M2, T.ov], [6, Q, T.iq], [7, M2, T.iv], [8, Q, T.uq], [9, M2, T.uv], [10, Q, T.aq], [11, M2, T.av], [12, Q, T.cq], [13, M2, T.cv]], 13);
  if (F.partial) { ws.mergeCells(end + 2, 1, end + 2, 13); const x = ws.getCell(end + 2, 1); x.value = `หมายเหตุ: ระบบเริ่มนับยอดคงเหลือตั้งแต่ ${th(F.firstOB)} (ยอดยกมาจาก Excel นับเป็น "รับเข้า") ช่วงก่อนหน้านั้นมีเฉพาะรายการเบิกจาก Excel`; x.font = { name:XF, size:9, italic:true, color:{ argb:XC.mut } }; }
  ws.autoFilter = { from:{ row:5, column:1 }, to:{ row:end - 1, column:13 } }; ws.views = [{ state:'frozen', ySplit:5, xSplit:2, showGridLines:false }]; ws.pageSetup.printTitlesRow = '4:5';
}

function stockSheets(wb, d) {
  const bal = balanceAt(d), by = {};
  for (const { l, left } of bal) { const o = by[l.item] || (by[l.item] = { q:0, v:0 }); o.q += left; o.v += left * l.cost; }
  const items = S.items.filter(i => by[i.code] || i.active !== false);
  let ws = xSheet(wb, 'คงเหลือรายรหัส', [12, 40, 9, 11, 8, 14, 11, 10]);
  xHead(ws, 'รายงานอะไหล่คงเหลือ (สรุปรายรหัส)', `ณ วันที่ ${th(d)} · ${items.length} รหัส`, 8);
  let end = xTable(ws, 4, ['รหัส', 'ชื่ออะไหล่', 'แหล่ง', 'คงเหลือ', 'หน่วย', 'มูลค่า (ทุน)', 'จุดสั่งซื้อ', 'สถานะ'],
    items.map(i => { const q = by[i.code]?.q || 0; return [i.code, i.name, i.src || '', q, i.unit, +(by[i.code]?.v || 0).toFixed(2), i.min, q <= 0 ? 'หมด' : q <= i.min ? 'ใกล้หมด' : '']; }),
    ['', '', '', Q, '', M2, Q, ''], { wrap:[false, true], color:[null, null, null, null, null, null, null, XC.pink] });
  xTotal(ws, end, 5, end - 1, 'รวม', [[4, Q, sumOf(Object.values(by), o => o.q)], [6, M2, sumOf(Object.values(by), o => o.v)]], 8);
  ws.autoFilter = { from:{ row:4, column:1 }, to:{ row:end - 1, column:8 } }; ws.views = [{ state:'frozen', ySplit:4, showGridLines:false }]; ws.pageSetup.printTitlesRow = '4:4';

  ws = xSheet(wb, 'คงเหลือรายล็อต', [12, 36, 13, 9, 12, 10, 8, 12, 14], true);
  xHead(ws, 'รายงานอะไหล่คงเหลือ (รายล็อต)', `ณ วันที่ ${th(d)} · ${bal.length} ล็อต · ล็อตเก่าถูกเบิกก่อน`, 9);
  const lots = bal.slice().sort((p, q) => p.l.item < q.l.item ? -1 : p.l.item > q.l.item ? 1 : p.l.recv_date < q.l.recv_date ? -1 : 1);
  end = xTable(ws, 4, ['รหัส', 'ชื่ออะไหล่', 'ล็อต', 'ต้นทาง', 'วันที่รับ', 'คงเหลือ', 'หน่วย', 'ทุน/หน่วย', 'มูลค่า'],
    lots.map(({ l, left }) => [l.item, S.map[l.item]?.name || '', l.id, l.src || '', th(l.recv_date), left, S.map[l.item]?.unit || '', l.cost, +(left * l.cost).toFixed(2)]),
    ['', '', '', '', '', Q, '', M2, M2], { wrap:[false, true] });
  xTotal(ws, end, 5, end - 1, 'รวม', [[6, Q, sumOf(lots, x => x.left)], [9, M2, sumOf(lots, x => x.left * x.l.cost)]], 9);
  ws.autoFilter = { from:{ row:4, column:1 }, to:{ row:end - 1, column:9 } }; ws.views = [{ state:'frozen', ySplit:4, showGridLines:false }]; ws.pageSetup.printTitlesRow = '4:4';
}

function traceSheet(wb, d) {
  const ws = xSheet(wb, 'เส้นทาง', [11, 13, 11, 12, 30, 16, 8, 11, 28, 28, 11, 9], true);
  const mv = S.moves.filter(m => !m.pending && m.move_date <= d);
  xHead(ws, 'เส้นทางอะไหล่ (ต้นทาง → ปลายทาง)', `ทุกความเคลื่อนไหวถึงวันที่ ${th(d)} · ${mv.length} รายการ`, 12);
  const end = xTable(ws, 4, ['วันที่', 'เอกสาร', 'ประเภท', 'รหัส', 'ชื่ออะไหล่', 'ล็อต', 'จำนวน', 'ทุน/หน่วย', 'ต้นทาง', 'ปลายทาง', 'ผู้เบิก', 'สถานะ'],
    mv.map(m => [th(m.move_date), m.doc, ({ IN:'รับเข้า', OUT:'เบิก', ADJ:'ตัด/ปรับ', OB:'ยอดยกมา', HIST:'เบิก (Excel)' })[m.kind], m.item, iname(m), m.lot, m.qty, m.cost, m.from_txt, m.to_txt, m.tech, m.void ? 'ยกเลิก' : '']),
    ['', '', '', '', '', '', Q, M2, '', '', '', ''], { wrap:[false, false, false, false, true, false, false, false, true, true], color:[null, null, null, null, null, null, null, null, null, null, null, XC.pink] });
  ws.autoFilter = { from:{ row:4, column:1 }, to:{ row:Math.max(4, end - 1), column:12 } }; ws.views = [{ state:'frozen', ySplit:4, showGridLines:false }]; ws.pageSetup.printTitlesRow = '4:4';
}

async function exportXlsx(o = {}) {
  toast('กำลังสร้างไฟล์…');
  try { await (xlsxP = xlsxP || loadScript('vendor/exceljs.min.js')); } catch (e) { xlsxP = null; return toast('โหลดตัวสร้าง Excel ไม่ได้ ลองใหม่เมื่อมีเน็ต'); }
  try {
    await document.fonts?.ready;
    const d = o.asOf || today(), p = o.period || d.slice(0, 4); asOf = d;
    const all = outs().filter(x => x.move_date <= d);
    const wb = new ExcelJS.Workbook(); wb.creator = 'สต็อกอะไหล่'; wb.created = new Date(); wb.calcProperties.fullCalcOnLoad = true;
    dashSheet(wb, all, d);
    slipSheet(wb, slipRows(p).filter(x => x.move_date <= d), p, d);
    flowSheet(wb, p, d);
    stockSheets(wb, d);
    traceSheet(wb, d);
    const buf = await wb.xlsx.writeBuffer();
    const url = URL.createObjectURL(new Blob([buf], { type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
    const be = d.split('-'), a = document.createElement('a'); a.href = url;
    a.download = o.period ? `สรุปใบเบิก ${spName(p)}.xlsx` : `รายงานสต็อกอะไหล่ ณ ${+be[2]}-${+be[1]}-${+be[0] + 543}.xlsx`;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 5000);
    toast('ดาวน์โหลดแล้ว');
  } catch (e) { console.error(e); toast('สร้างไฟล์ไม่สำเร็จ: ' + e.message); }
}

async function vUsers() {
  if (!me || me.role !== 'admin') { view.innerHTML = '<p class="card">เฉพาะแอดมิน</p>'; return; }
  view.innerHTML = '<h1>ผู้ใช้</h1><p class="empty">กำลังโหลด…</p>';
  const { data, error } = await sb.from('profiles').select('*').order('created_at');
  if (cur !== 'users') return;
  if (error) { view.innerHTML = '<h1>ผู้ใช้</h1><p class="card">โหลดไม่ได้: ' + esc(error.message) + '</p>'; return; }
  const R = [['pending','รออนุมัติ (ยังเข้าไม่ได้)'],['view','ดูอย่างเดียว'],['edit','แก้ไขได้'],['admin','แอดมิน']];
  view.innerHTML = `<h1>ผู้ใช้</h1>
  <form class="card" id="uf" autocomplete="off"><h2>เพิ่มผู้ใช้ใหม่</h2>
   <div class="form ucols">
    <div><label for="nu">ชื่อผู้ใช้ (ใช้ล็อกอิน)</label><input id="nu" required pattern="[A-Za-z0-9._\\-]{2,30}" title="ภาษาอังกฤษ ตัวเลข . _ - ยาว 2-30 ตัว ไม่มีเว้นวรรค" autocapitalize="none" spellcheck="false" placeholder="เช่น kan"></div>
    <div><label for="nn">ชื่อที่แสดง</label><input id="nn" placeholder="เช่น กันต์"></div>
    <div><label for="np">รหัสผ่าน</label><input id="np" required minlength="6" autocomplete="new-password" placeholder="อย่างน้อย 6 ตัว"></div>
    <div><label for="nr">สิทธิ์</label><select id="nr"><option value="view">ดูอย่างเดียว</option><option value="edit">แก้ไขได้</option><option value="admin">แอดมิน</option></select></div>
   </div>
   <button class="primary" type="submit" style="margin-top:12px">สร้างผู้ใช้</button>
   <p class="note">สร้างแล้วล็อกอินได้ทันที ส่งชื่อผู้ใช้กับรหัสผ่านให้เจ้าตัวได้เลย</p>
  </form>
  <h2 style="margin-top:24px">ผู้ใช้ทั้งหมด (${data.length})</h2>
  <div class="list">${data.map(u => { const self = u.id === me.id; return `<div class="row urow" style="cursor:default"><div><b>${esc(u.name || un(u.email))}</b>${self ? '<span class="tag">คุณ</span>' : ''}${u.role === 'pending' ? '<span class="tag low">ปิดอยู่</span>' : ''}<br><small>ล็อกอิน: ${esc(un(u.email))}</small></div>
   <div class="uact"><select data-role="${esc(u.id)}" aria-label="สิทธิ์ของ ${esc(un(u.email))}" ${self ? 'disabled' : ''}>${R.map(r => `<option value="${r[0]}" ${u.role === r[0] ? 'selected' : ''}>${r[0] === 'pending' ? 'ปิดการใช้งาน' : r[1]}</option>`).join('')}</select>
   <button class="sm" data-uact="name" data-id="${esc(u.id)}" data-v="${esc(u.name || '')}">แก้ชื่อ</button><button class="sm" data-uact="pass" data-id="${esc(u.id)}" data-v="${esc(un(u.email))}">ตั้งรหัสใหม่</button>${self ? '' : `<button class="sm" data-uact="del" data-id="${esc(u.id)}" data-v="${esc(u.name || un(u.email))}">ลบ</button>`}</div></div>`; }).join('')}</div>`;
}
const noFn = e => /function|schema cache/i.test(e.message) ? 'ยังไม่ได้รัน 03_users.sql ใน Supabase' : e.message;
async function createUser(e) {
  e.preventDefault();
  const b = e.target.querySelector('button[type=submit]'); b.disabled = true;
  const user = $('#nu').value.trim().toLowerCase();
  const { error } = await sb.rpc('admin_create_user', { p_user: user, p_pass: $('#np').value, p_role: $('#nr').value, p_name: $('#nn').value.trim() || null });
  b.disabled = false;
  if (error) return toast('สร้างไม่ได้: ' + noFn(error));
  toast('สร้างผู้ใช้ ' + user + ' แล้ว'); vUsers();
}
async function userAct(d) {
  let r;
  if (d.uact === 'name') { const v = prompt('ชื่อที่แสดง', d.v); if (v == null) return; r = await sb.from('profiles').update({ name: v.trim() || null }).eq('id', d.id); }
  else if (d.uact === 'pass') { const v = prompt('รหัสผ่านใหม่ของ ' + d.v + ' (อย่างน้อย 6 ตัว)'); if (v == null) return; if (v.length < 6) return toast('รหัสผ่านต้องมีอย่างน้อย 6 ตัว'); r = await sb.rpc('admin_set_password', { p_id: d.id, p_pass: v }); if (!r.error) toast('ตั้งรหัสใหม่ให้ ' + d.v + ' แล้ว'); }
  else if (d.uact === 'del') { if (!confirm('ลบผู้ใช้ ' + d.v + ' ?\nประวัติการเบิกที่เคยบันทึกยังอยู่ครบ\n(ถ้าแค่ไม่ให้เข้าชั่วคราว ให้เลือก "ปิดการใช้งาน" แทน)')) return; r = await sb.rpc('admin_delete_user', { p_id: d.id }); if (!r.error) toast('ลบ ' + d.v + ' แล้ว'); }
  if (r?.error) return toast('ไม่สำเร็จ: ' + noFn(r.error));
  vUsers();
}

/* ---------- รายละเอียดอะไหล่ ---------- */
function openItem(code) {
  sel = code; const i = S.map[code]; if (!i) return;
  const mv = S.moves.filter(m => m.item === code), hist = mv.filter(m => m.kind === 'HIST');
  const ed = canEdit(), fl = i.lots.find(l => l.left > 0);
  const shown = i.lots.filter(l => l.left > 0 || mv.some(m => m.lot === l.id && (m.kind === 'OUT' || m.kind === 'ADJ'))).slice(-30);
  pn.innerHTML = `<div class="between"><small>${esc(i.code)} · ${esc(i.src||'')}</small><button data-act="close">ปิด</button></div>
  <h1 style="font-size:30px;margin-top:8px">${esc(i.name)}</h1>
  <div class="figs" style="margin:12px 0"><div><small>คงเหลือ</small><b>${nf(i.qty)} <small>${esc(i.unit)}</small></b></div><div><small>มูลค่า</small><b>${baht(i.val)}</b></div><div><small>จุดสั่งซื้อ</small>${ed ? `<input id="minq" inputmode="numeric" value="${i.min}" aria-label="จุดสั่งซื้อ" style="margin-top:4px">` : `<b>${i.min}</b>`}</div></div>
  <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px">${ed ? `<button class="primary" data-act="toIssue" ${i.qty ? '' : 'disabled'}>เบิกตัวนี้</button><button data-act="toRecv">รับเข้า</button>` : ''}<button data-act="qr" ${i.qty ? '' : 'disabled'}>พิมพ์ป้าย QR</button></div>
  ${ed ? `<details class="card" style="padding:12px 16px"><summary style="cursor:pointer;min-height:32px">ตัดสต็อก / ปรับลด</summary><div class="form" style="margin-top:10px"><div><label for="aq">จำนวน</label><input id="aq" inputmode="numeric" value="1"></div><div><label for="ar">เหตุผล (ปลายทาง)</label><select id="ar">${REASONS.map(r => `<option>${r}</option>`).join('')}</select></div></div><button class="ink" data-act="adj" style="margin-top:10px">ยืนยันตัดสต็อก</button></details>` : ''}
  <h2 style="margin-top:8px">ล็อตและเส้นทาง</h2>
  ${shown.map(l => { const o = mv.filter(m => m.lot === l.id && (m.kind === 'OUT' || m.kind === 'ADJ'));
    return `<div class="lot ${l === fl ? 'fifo' : ''}"><div class="lh"><b class="num">${esc(l.id)}</b><span>เหลือ <b>${nf(l.left)}</b>/${nf(l.qty)} · ทุน ${baht(l.cost, 2)}</span></div>
    ${l === fl ? '<small style="color:var(--pink);font-weight:700">ล็อตนี้จะถูกเบิกก่อน (FIFO)</small>' : ''}
    <div class="path"><span class="pt">ต้นทาง</span>${String(l.doc||'').startsWith('OB') ? 'ยอดยกมา Excel พ.ย.69 · ' + esc(l.src) : esc(l.src) + (l.ref ? ' · ' + esc(l.ref) : '') + ' · ' + esc(l.doc)} · ${th(l.recv_date)}</div>
    ${o.map(m => `<div class="path ${m.void ? 'void' : ''}" style="${m.void ? 'text-decoration:line-through' : ''}"><span class="pt">ปลายทาง</span>${th(m.move_date)} · ${m.pending ? 'รอซิงก์' : esc(m.doc)} · ${esc(m.to_txt)} ×${nf(m.qty)}${m.tech ? ' · ' + esc(m.tech) : ''}${ed && !m.void && !m.pending && m.doc ? ` <button class="sm" data-void="${esc(m.doc)}">ยกเลิกเอกสาร</button>` : ''}</div>`).join('')}</div>`; }).join('') || '<p class="mut">ไม่มีล็อตที่มีของ</p>'}
  <h2 style="margin-top:20px">ประวัติเบิกจาก Excel</h2>
  <div class="list">${hist.map(mvRow).join('') || '<p class="empty">ไม่มีประวัติ</p>'}</div>`;
  $('#drawer').classList.add('open');
}
const closeItem = () => { $('#drawer').classList.remove('open'); sel = null; };

let qrP = null;
async function printQR() {
  const i = S.map[sel]; const ls = i.lots.filter(l => l.left > 0 && !l.pending);
  try { await (qrP = qrP || loadScript('vendor/qrcode.min.js')); } catch (e) { qrP = null; return toast('โหลดตัวสร้าง QR ไม่ได้'); }
  const lab = [];
  for (const l of ls) for (let k = 0; k < Math.min(l.left, 50); k++) lab.push(l);
  $('#print').innerHTML = `<div class="labels">${lab.map((l,k) => `<div class="lbl"><div class="q" id="pq${k}"></div><b>${esc(i.code)}</b><br>${esc(i.name)}<br>${esc(l.id)}</div>`).join('')}</div>`;
  lab.forEach((l,k) => { try { new QRCode(document.getElementById('pq' + k), { text: i.code + '|' + l.id, width:96, height:96, correctLevel: QRCode.CorrectLevel.M }); } catch (e) {} });
  setTimeout(() => window.print(), 300);
}

function adjust() {
  const i = S.map[sel], n = +$('#aq').value, why = $('#ar').value;
  if (!(n > 0) || n > i.qty) return toast('จำนวนไม่ถูกต้อง');
  enqueue('adjust', { date:today(), item:i.code, qty:n, reason:why }, 'ตัดสต็อกแล้ว');
  openItem(i.code);
}
function voidDoc(doc) { enqueue('void_doc', { doc }, 'ยกเลิก ' + doc + ' แล้ว'); if (sel) openItem(sel); }
function undo(u) {
  if (u.cid) { const op = queue.find(o => o.cid === u.cid); if (op && op.status === 'wait' && !flushing) { queue = queue.filter(o => o !== op); saveQueue(); derive(); render(true); if (sel) openItem(sel); toast('ยกเลิกแล้ว'); return; } if (op && op.doc) u = { doc: op.doc }; else return toast('กำลังส่ง ลองยกเลิกจากหน้าเส้นทางอีกครั้ง'); }
  if (u.doc) voidDoc(u.doc);
}

/* ---------- สแกน QR ด้วยกล้อง ---------- */
let stream = null, jsqrP = null, scanning = false;
async function scan() {
  try { await (jsqrP = jsqrP || loadScript('vendor/jsQR.js')); } catch (e) { jsqrP = null; return toast('โหลดตัวสแกนไม่ได้'); }
  try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } }); }
  catch (e) { return toast('เปิดกล้องไม่ได้ กรุณาอนุญาตการใช้กล้อง'); }
  const v = $('#vid'); v.srcObject = stream; await v.play().catch(() => {});
  $('#cam').classList.add('open'); scanning = true;
  const c = document.createElement('canvas'), x = c.getContext('2d', { willReadFrequently: true });
  const tick = () => {
    if (!scanning) return;
    if (v.readyState >= 2) {
      const w = 480, h = Math.round(v.videoHeight / v.videoWidth * w) || 360; c.width = w; c.height = h;
      x.drawImage(v, 0, 0, w, h);
      const r = jsQR(x.getImageData(0, 0, w, h).data, w, h, { inversionAttempts: 'dontInvert' });
      if (r && r.data) { const code = r.data.split('|')[0].trim(); if (S.map[code]) { stopScan(); onScan(code); return; } $('#camt').textContent = 'ไม่รู้จักรหัส ' + code; }
    }
    requestAnimationFrame(tick);
  };
  tick();
}
function stopScan() { scanning = false; $('#cam').classList.remove('open'); if (stream) stream.getTracks().forEach(t => t.stop()); stream = null; }
function onScan(code) {
  if (navigator.vibrate) navigator.vibrate(60);
  if (cur === 'issue' && canEdit()) { addToCart(code); lines(); toast('เพิ่ม ' + S.map[code].name); }
  else openItem(code);
}

/* ================= หน้าเข้าสู่ระบบ ================= */
const DOM = '@store.local';
const toEmail = s => { s = s.trim().toLowerCase(); return s.includes('@') ? s : s + DOM; };
const un = e => String(e || '').replace(DOM, '');
function showLogin(mode = 'in', msg = '') {
  document.body.className = 'out';
  $('#main').style.display = 'none';
  const T = { in: ['เข้าสู่ระบบ', 'เข้าสู่ระบบ'], up: ['สมัครใช้งาน', 'สมัคร'], forgot: ['ลืมรหัสผ่าน', 'ส่งลิงก์ตั้งรหัสใหม่'], reset: ['ตั้งรหัสผ่านใหม่', 'บันทึกรหัสใหม่'] }[mode];
  $('#login').innerHTML = `<div class="login"><form class="card" id="lf" data-mode="${mode}">
   <h1 style="font-size:30px">สต็อกอะไหล่</h1><h2 style="margin:0">${T[0]}</h2>
   ${msg ? `<p class="note" style="color:var(--ink)">${esc(msg)}</p>` : ''}
   ${mode !== 'reset' ? `<div><label for="em">ชื่อผู้ใช้</label><input id="em" autocomplete="username" autocapitalize="none" spellcheck="false" required></div>` : ''}
   ${mode !== 'forgot' ? `<div><label for="pw">${mode === 'reset' ? 'รหัสผ่านใหม่' : 'รหัสผ่าน'}</label><input id="pw" type="password" autocomplete="${mode === 'in' ? 'current-password' : 'new-password'}" minlength="6" required></div>` : ''}
   <button class="primary" type="submit">${T[1]}</button>
   <div class="between">${mode === 'in' ? '<small class="mut">ยังไม่มีบัญชีหรือลืมรหัสผ่าน ติดต่อแอดมิน</small>' : mode !== 'reset' ? '<button type="button" class="sm" data-lm="in">กลับไปเข้าสู่ระบบ</button>' : ''}</div>
  </form></div>`;
}
async function onLogin(e) {
  e.preventDefault();
  const f = e.target, mode = f.dataset.mode, em = toEmail($('#em')?.value || ''), pw = $('#pw')?.value;
  const b = f.querySelector('button[type=submit]'); b.disabled = true;
  let r;
  if (mode === 'in') r = await sb.auth.signInWithPassword({ email: em, password: pw });
  else if (mode === 'up') { r = await sb.auth.signUp({ email: em, password: pw, options: { emailRedirectTo: location.origin + location.pathname } }); if (!r.error) { b.disabled = false; return r.data.session ? null : showLogin('in', 'สมัครแล้ว ถ้ามีอีเมลยืนยันให้กดลิงก์ในอีเมลก่อน จากนั้นรอแอดมินอนุมัติ'); } }
  else if (mode === 'forgot') { r = await sb.auth.resetPasswordForEmail(em, { redirectTo: location.origin + location.pathname }); if (!r.error) return showLogin('in', 'ส่งลิงก์ไปที่อีเมลแล้ว'); }
  else if (mode === 'reset') { r = await sb.auth.updateUser({ password: pw }); if (!r.error) { recovering = false; toast('ตั้งรหัสใหม่แล้ว'); history.replaceState(null, '', location.pathname); return start(); } }
  b.disabled = false;
  if (r && r.error) toast(/Invalid login/i.test(r.error.message) ? 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง' : r.error.message);
}

/* ================= เริ่มทำงาน ================= */
const V = { home:vHome, stock:vStock, issue:vIssue, receive:vReceive, trace:vTrace, reports:vReports, slip:vSlip, users:vUsers };
function render(soft) {
  if (!S || !me) return;
  for (const a of document.querySelectorAll('#nav a')) { a.classList.toggle('on', a.dataset.v === cur); a.style.display = (a.classList.contains('ed') && !canEdit()) || (a.classList.contains('adm') && me.role !== 'admin') ? 'none' : ''; }
  setSync();
  // ระหว่างพิมพ์ในฟอร์ม ไม่วาดหน้าใหม่ทั้งหน้า (กันเคอร์เซอร์หลุด)
  if (soft) {
    if (cur === 'issue') { lines(); }
    else if (cur === 'receive' || cur === 'users') {}
    else if (cur === 'stock') stockRes();
    else if (cur === 'trace') traceRes();
    else V[cur]();
    if (sel && $('#drawer').classList.contains('open') && !document.activeElement?.closest('#pn')) openItem(sel);
    return;
  }
  V[cur]();
}
function route() { const h = location.hash.slice(1); cur = V[h] ? h : 'home'; showN = 100; render(); window.scrollTo(0, 0); }

let started = false, chan = null, booting = false, recovering = false;
async function start() {
  if (booting || recovering) return;
  booting = true;
  try { await boot(); } finally { booting = false; }
}
async function boot() {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) { me = null; return showLogin(); }
  const u = session.user;
  // แสดงข้อมูลในเครื่องทันที (ไม่ต้องรอเน็ต)
  me = (await idb.get('me:' + u.id)) || { id: u.id, email: u.email, role: 'view' };
  const c = await idb.get('srv:' + u.id); if (c) srv = c;
  queue = (await idb.get('queue:' + u.id)) || [];
  document.body.className = ''; $('#main').style.display = ''; $('#login').innerHTML = '';
  $('#me').textContent = me.name || un(me.email);
  if (c) { derive(); route(); }
  // ตรวจสิทธิ์ล่าสุดจากเซิร์ฟเวอร์
  const { data: p } = await sb.from('profiles').select('*').eq('id', u.id).maybeSingle();
  if (p) { me = p; idb.set('me:' + u.id, p); $('#me').textContent = p.name || un(p.email); }
  if (me.role === 'pending') { view.innerHTML = `<h1>รออนุมัติ</h1><p class="card">บัญชี ${esc(un(me.email))} สมัครแล้ว รอแอดมินอนุมัติสิทธิ์ แล้วกดรีเฟรชหน้านี้</p>`; for (const a of document.querySelectorAll('#nav a')) a.style.display = 'none'; return; }
  if (!c) { srv = { items:{}, lots:{}, moves:{}, cursor:null }; view.innerHTML = '<p class="empty">กำลังโหลดข้อมูลครั้งแรก…</p>'; }
  await pull(); if (!S) { derive(); } if (!c) route(); else render(true);
  fillLists();
  flush();
  if (!started) {
    started = true;
    chan = sb.channel('db').on('postgres_changes', { event:'*', schema:'public', table:'moves' }, soon)
      .on('postgres_changes', { event:'*', schema:'public', table:'lots' }, soon)
      .on('postgres_changes', { event:'*', schema:'public', table:'items' }, soon).subscribe();
    setInterval(() => { if (document.visibilityState === 'visible') { flush(); pull(); } }, 30000);
  }
}
function fillLists() {
  const cs = {}, ts = {};
  for (const m of S.moves) if (m.kind === 'OUT' || m.kind === 'HIST') { if (m.to_txt) cs[m.to_txt] = (cs[m.to_txt]||0) + 1; if (m.tech) ts[m.tech] = (ts[m.tech]||0) + 1; }
  $('#custs').innerHTML = Object.keys(cs).sort((a,b) => cs[b] - cs[a]).slice(0, 500).map(c => `<option value="${esc(c)}">`).join('');
  $('#techs').innerHTML = Object.keys(ts).sort((a,b) => ts[b] - ts[a]).map(c => `<option value="${esc(c)}">`).join('');
}

/* ================= เหตุการณ์ ================= */
/* ทูลทิปของกราฟ (เมาส์ชี้หรือกด Tab ไปที่แท่ง) */
const tipEl = document.createElement('div'); tipEl.id = 'tip'; tipEl.setAttribute('role', 'tooltip'); document.body.appendChild(tipEl);
function tipFor(e) {
  const el = e.target.closest?.('[data-tip]');
  if (!el) { tipEl.classList.remove('show'); return; }
  tipEl.textContent = el.dataset.tip; tipEl.classList.add('show');
  const r = el.getBoundingClientRect(), w = tipEl.offsetWidth, h = tipEl.offsetHeight;
  const st = el.querySelector('.stk')?.getBoundingClientRect(), anchor = st && st.height ? st.top : r.top + r.height / 2;
  tipEl.style.left = Math.max(8, Math.min(innerWidth - w - 8, r.left + r.width / 2 - w / 2)) + 'px';
  tipEl.style.top = (anchor - h - 10 < 8 ? r.bottom + 8 : anchor - h - 10) + 'px';
}
document.addEventListener('pointerover', tipFor);
document.addEventListener('focusin', tipFor);
addEventListener('scroll', () => tipEl.classList.remove('show'), { passive: true });

document.addEventListener('submit', e => { if (e.target.id === 'lf') onLogin(e); else if (e.target.id === 'uf') createUser(e); });
document.addEventListener('click', async e => {
  const t = e.target.closest('[data-act],[data-item],[data-f],[data-t],[data-k],[data-m],[data-add],[data-pick],[data-inc],[data-dec],[data-rm],[data-lm],[data-void],[data-retry],[data-drop],[data-uact],[data-st],[data-sf],#saveI,#saveR');
  if (!t) return;
  const d = t.dataset;
  if (d.uact) return userAct(d);
  if (d.st) { stab = d.st; vSlip(); return; }
  if (d.sf) { sflt = d.sf; vSlip(); return; }
  if (t.id === 'saveI') return saveIssue();
  if (t.id === 'saveR') return saveRecv();
  if (d.lm) return showLogin(d.lm);
  if (d.add) { addToCart(d.add); $('#q2').value = ''; $('#sug').innerHTML = ''; lines(); $('#q2').focus(); return; }
  if (d.pick) { rcv.code = d.pick; const i = S.map[d.pick], l = i.lots.at(-1); if (l && rcv.cost === '') rcv.cost = l.cost; if (i.src && SRCS.includes(i.src)) rcv.src = i.src; vReceive(); return; }
  if (d.inc != null) { cart[d.inc].qty++; lines(); return; }
  if (d.dec != null) { cart[d.dec].qty = Math.max(1, cart[d.dec].qty - 1); lines(); return; }
  if (d.rm != null) { cart.splice(+d.rm, 1); lines(); return; }
  if (d.f) { filt = d.f; showN = 100; vStock(); return; }
  if (d.t) { form.cust = $('#cust').value; form.tech = $('#tech').value; form.note = $('#note').value; form.type = d.t; for (const b of document.querySelectorAll('#typ button')) b.classList.toggle('on', b.dataset.t === d.t); lines(); return; }
  if (d.k) { tk = d.k; showN = 100; vTrace(); return; }
  if (d.m) { rcv.isNew = d.m === 'new'; rcv.code = ''; vReceive(); return; }
  if (d.void) { voidDoc(d.void); return; }
  if (d.retry) { const o = queue.find(o => o.cid === d.retry); if (o) { o.status = 'wait'; o.err = null; saveQueue(); derive(); render(true); flush(); } return; }
  if (d.drop) { queue = queue.filter(o => o.cid !== d.drop); saveQueue(); derive(); render(true); return; }
  if (d.item && !d.act) { openItem(d.item); return; }
  const a = d.act;
  if (a === 'close') closeItem();
  else if (a === 'more') { showN += 200; cur === 'stock' ? stockRes() : traceRes(); }
  else if (a === 'toIssue') { addToCart(sel); closeItem(); if (cur === 'issue') vIssue(); else location.hash = 'issue'; }
  else if (a === 'toRecv') { rcv.isNew = false; rcv.code = sel; rcv.cost = S.map[sel].lots.at(-1)?.cost ?? ''; closeItem(); if (cur === 'receive') vReceive(); else location.hash = 'receive'; }
  else if (a === 'qr') printQR();
  else if (a === 'adj') adjust();
  else if (a === 'rclr') { rcv.code = ''; vReceive(); }
  else if (a === 'xlsx') exportXlsx({ asOf: $('#asof')?.value || today() });
  else if (a === 'slipPrint') slipPrint();
  else if (a === 'slipXlsx') { const e = sp.length === 4 ? sp + '-12-31' : mEnd(sp); exportXlsx({ asOf: e < today() ? e : today(), period: sp }); }
  else if (a === 'mon') { rm = d.v; tipEl.classList.remove('show'); vReports(); }
  else if (a === 'goact') $('#act')?.scrollIntoView({ behavior: 'smooth' });
  else if (a === 'scan') scan();
  else if (a === 'camoff') stopScan();
  else if (a === 'sync') { flush(); pull(); }
  else if (a === 'me') {
    pn.innerHTML = `<div class="between"><h2 style="margin:0">บัญชี</h2><button data-act="close">ปิด</button></div><div class="card" style="margin-top:12px"><b>${esc(me.name || '')}</b><br><small>${esc(un(me.email))} · สิทธิ์: ${({ admin:'แอดมิน', edit:'แก้ไขได้', view:'ดูอย่างเดียว', pending:'รออนุมัติ' })[me.role]}</small></div>
    ${me.role === 'admin' ? '<p><a href="#users" data-act="close">จัดการผู้ใช้</a></p>' : ''}
    <details class="card" style="padding:12px 16px"><summary style="cursor:pointer;min-height:32px">ดาวน์โหลด Excel</summary><div style="margin-top:10px"><label for="asof">ยอดคงเหลือ ณ วันที่</label><input type="date" id="asof" value="${esc(asOf)}"><p class="note">มี 4 แผ่น: คงเหลือรายล็อต, สรุปรายรหัส, รายการเบิกตั้งแต่ต้นปีถึงวันที่เลือก, เส้นทางทั้งหมด</p><button class="ink" data-act="xlsx" style="margin-top:10px">ดาวน์โหลด</button></div></details>
    <button class="ink" data-act="logout">ออกจากระบบ</button><p class="note">ออกจากระบบจะลบข้อมูลที่เก็บในเครื่องนี้${queue.some(o => o.status !== 'done') ? ' · <b style="color:var(--pink)">ยังมีรายการที่ยังไม่ได้ส่ง</b>' : ''}</p>`;
    sel = null; $('#drawer').classList.add('open');
  }
  else if (a === 'logout') {
    if (queue.some(o => o.status === 'wait') && !t.dataset.sure) { t.dataset.sure = 1; t.textContent = 'ยังมีรายการรอส่ง กดอีกครั้งเพื่อออก'; return; }
    await sb.auth.signOut(); await idb.clear(); srv = { items:{}, lots:{}, moves:{}, cursor:null }; queue = []; S = null; me = null; closeItem(); showLogin();
  }
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') { if (scanning) stopScan(); else if ($('#drawer').classList.contains('open')) closeItem(); }
  if (e.key === 'Enter' && e.target.matches('.row[tabindex]')) e.target.click();
  if (e.key === 'Enter' && e.target.id === 'q2') { const f = $('#sug [data-add]'); if (f) { e.preventDefault(); f.click(); } }
  if (e.key === 'Enter' && e.target.id === 'q3') { const f = $('#sug3 [data-pick]'); if (f) { e.preventDefault(); f.click(); } }
});
document.addEventListener('input', e => {
  const t = e.target;
  if (t.id === 'q') { q = t.value; showN = 100; stockRes(); }
  else if (t.id === 'tq') { tq = t.value; showN = 100; traceRes(); }
  else if (t.id === 'q2') $('#sug').innerHTML = sugBox(suggest(t.value), 'data-add');
  else if (t.id === 'q3') $('#sug3').innerHTML = sugBox(suggest(t.value), 'data-pick');
  else if (t.dataset.q != null) { const v = parseInt(t.value, 10); if (v > 0) { cart[t.dataset.q].qty = v; const k = t.dataset.q; lines(); const n = document.querySelector(`[data-q="${k}"]`); n.focus(); try { n.setSelectionRange(99, 99); } catch (x) {} } }
  else if (t.dataset.pr != null) cart[t.dataset.pr].price = t.value;
  else if (t.id === 'rq' || t.id === 'rc' || t.id === 'rr') rcv[{ rq:'qty', rc:'cost', rr:'ref' }[t.id]] = t.value;
  else if (t.id === 'cust' || t.id === 'tech' || t.id === 'note') form[t.id] = t.value;
});
document.addEventListener('change', async e => {
  const t = e.target;
  if (t.id === 'rm') { rm = t.value; vReports(); }
  else if (t.id === 'sp') { sp = t.value; vSlip(); }
  else if (t.id === 'asof') asOf = t.value;
  else if (t.id === 'minq') { const v = parseInt(t.value, 10); if (v >= 0) enqueue('item', { code: sel, set: { min_qty: v } }); }
  else if (t.id === 'rs') rcv.src = t.value;
  else if (t.id === 'rd') rcv.date = t.value;
  else if (t.id === 'date') form.date = t.value;
  else if (t.dataset.role) { const { error } = await sb.from('profiles').update({ role: t.value }).eq('id', t.dataset.role); toast(error ? 'เปลี่ยนสิทธิ์ไม่ได้: ' + error.message : 'เปลี่ยนสิทธิ์แล้ว'); }
});
$('#undo').onclick = () => { $('#toast').classList.remove('show'); if (lastUndo) undo(lastUndo); };
window.addEventListener('hashchange', () => { if (me && S) route(); });
window.addEventListener('online', () => { online = true; flush(); pull(); });
window.addEventListener('offline', () => { online = false; setSync(); });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && me) { flush(); pull(); } });
// เรียก supabase ภายใน callback ตรงๆ ไม่ได้ (ค้าง) จึงเลื่อนไปทำทีหลัง
sb.auth.onAuthStateChange((ev) => setTimeout(() => {
  if (ev === 'PASSWORD_RECOVERY') { recovering = true; showLogin('reset'); }
  else if (ev === 'SIGNED_IN' && !me) start();
}, 0));
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
start();
}
