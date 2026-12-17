const express = require('express');
const path = require('path');
const crypto = require('crypto');
const store = require('./db');
let db; // filled by store.init() before the server starts
const save = store.save;

const PORT = process.env.PORT || 3000;
const ADMIN_USER = process.env.ADMIN_USER || 'admin';
const ADMIN_PASS = process.env.ADMIN_PASS || 'admin123';
const MANAGER_PIN = process.env.MANAGER_PIN || '1234';
const ME = 'c0'; // demo customer (Chhat Borey)
const HOLD_MIN = 10, GRACE_MIN = 15;

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));

const round = n => Math.round(n * 100) / 100;
const nowMs = () => Date.now();
const lotOf = id => db.lots.find(l => l.id === id);
const zoneOf = (lot, name) => lot.zones.find(z => z.name === name);
const slotOf = (lotId, code) => db.slots.find(s => s.lotId === lotId && s.code === code);
const bad = (res, msg, code = 400) => res.status(code).json({ error: msg });

// ---------- helpers ----------
function expirePending() {
  let changed = false;
  for (const r of db.reservations) {
    if (r.status === 'pending' && new Date(r.payBy).getTime() < nowMs() && r.id !== 'R-0418') { r.status = 'expired'; changed = true; }
  }
  if (changed) save();
}
const isActive = r => r.status === 'pending' || r.status === 'confirmed';
const overlap = (r, from, to) => {
  const a = new Date(r.arrival).getTime(), b = a + r.hours * 3600e3;
  return a < to && b > from;
};
function slotState(slot, from, to, meId) {
  if (slot.status === 'occupied') return 'occupied';
  if (slot.status === 'maintenance') return 'maintenance';
  const hit = db.reservations.find(r => r.lotId === slot.lotId && r.code === slot.code && isActive(r) && overlap(r, from, to));
  if (hit) return hit.customerId === meId ? 'yours' : 'reserved';
  if (slot.status === 'reserved') return from < nowMs() + 3600e3 ? 'reserved' : 'available';
  return 'available';
}
function liveStatus(slot) {
  if (slot.status === 'occupied') return 'Occupied';
  if (slot.status === 'maintenance') return 'Maintenance';
  const t = nowMs();
  const hit = db.reservations.find(r => r.lotId === slot.lotId && r.code === slot.code && isActive(r) && overlap(r, t, t + 1800e3));
  return hit || slot.status === 'reserved' ? 'Reserved' : 'Available';
}
function lotSummary(lot) {
  const slots = db.slots.filter(s => s.lotId === lot.id);
  const t = nowMs();
  const free = slots.filter(s => slotState(s, t, t + 3600e3, null) === 'available').length;
  const full = free === 0;
  return { id: lot.id, name: lot.name, address: lot.address, distance: lot.distance, rate: lot.rate, vehicles: lot.vehicles, hours: lot.hours,
    zones: lot.zones.map(z => z.name), total: slots.length, free, taken: slots.length - free, state: lot.status === 'Closed' ? 'Closed' : full ? 'Full' : 'Open' };
}
function findCoupon(code, lotId, when) {
  const c = db.coupons.find(x => x.code === String(code || '').trim().toUpperCase());
  if (!c) return { error: 'This code isn’t valid. Check it and try again.' };
  if (c.status !== 'Active') return { error: `This code is ${c.status.toLowerCase()}.` };
  if (c.lotId && c.lotId !== lotId) return { error: `This code only works at ${c.applies}.` };
  if (c.weekend) { const d = new Date(when).getDay(); if (d !== 0 && d !== 6) return { error: 'This code only works on Saturday and Sunday.' }; }
  return { coupon: c };
}
function quote({ lotId, zone, hours, promo, arrival }) {
  const lot = lotOf(lotId); const z = lot && zoneOf(lot, zone);
  if (!z) return { error: 'Unknown zone' };
  hours = Math.max(1, Math.min(12, Number(hours) || 1));
  const rate = z.rate; const subtotal = round(rate * hours); let discount = 0, promoInfo = null;
  if (promo) {
    const f = findCoupon(promo, lotId, arrival || nowMs());
    if (f.error) return { error: f.error, rate, hours, subtotal, discount: 0, total: subtotal };
    const c = f.coupon;
    discount = c.kind === 'percent' ? subtotal * c.value / 100 : c.kind === 'freeHours' ? Math.min(subtotal, c.value * rate) : Math.min(subtotal, c.value);
    promoInfo = { code: c.code, label: c.kind === 'percent' ? `${c.value}% off` : c.kind === 'freeHours' ? `${c.value} free hours` : `$${c.value.toFixed(2)} off` };
  }
  discount = round(discount);
  return { rate, hours, subtotal, discount, total: round(subtotal - discount), promo: promoInfo };
}
const isNewPay = p => Number(p.id.slice(4)) >= 5522;
const revenueNow = () => round(db.revenue.base + 3 + db.payments.filter(isNewPay).reduce((a, p) => a + (p.status === 'Successful' ? p.amount : p.status === 'Refunded' ? -p.amount : 0), 0));
const hhmm = iso => new Date(iso).toTimeString().slice(0, 5);
const fmtDur = min => `${Math.floor(min / 60)}h ${String(Math.round(min % 60)).padStart(2, '0') === '00' ? 0 : Math.round(min % 60)}m`;
const durMin = s => s.durMin != null ? s.durMin : Math.max(0, ((s.exitAt ? new Date(s.exitAt) : new Date()) - new Date(s.entryAt)) / 60000);
const ticketNo = r => `SP-1120-${r.id.replace(/\D/g, '').padStart(4, '0')}`;
function addPayment(ref, method, amount, status = 'Successful') {
  const p = { id: `INV-${db.counters.inv++}`, ref, method, amount: round(amount), at: new Date().toISOString(), status };
  db.payments.unshift(p); return p;
}
function resView(r) {
  const lot = lotOf(r.lotId); const slot = slotOf(r.lotId, r.code);
  const z = slot && zoneOf(lot, slot.zone);
  return { ...r, ticket: ticketNo(r), lotName: lot.name, zone: slot ? slot.zone : '', slotType: slot ? slot.type : 'Standard', rate: z ? z.rate : lot.rate,
    gate: 'Gate 1', session: db.sessions.find(s => s.resId === r.id) || null };
}

// ---------- customer API ----------
app.get('/api/me', (req, res) => {
  const me = db.customers.find(c => c.id === ME);
  res.json({ id: me.id, name: me.name, phone: me.phone, membership: me.membership, vehicles: me.vehicles, prefs: db.prefs });
});
app.post('/api/me/vehicles', (req, res) => {
  const me = db.customers.find(c => c.id === ME);
  const plate = String(req.body.plate || '').trim().toUpperCase(); const type = req.body.type || 'Car';
  if (!/^[A-Z0-9][A-Z0-9 -]{3,12}$/.test(plate)) return bad(res, 'Enter a plate like PP 2A-1234.');
  if (me.vehicles.some(v => v.plate === plate)) return bad(res, 'That plate is already saved.');
  const v = { id: 'v' + crypto.randomBytes(3).toString('hex'), plate, type }; me.vehicles.push(v); save(); res.json(v);
});
app.delete('/api/me/vehicles/:id', (req, res) => {
  const me = db.customers.find(c => c.id === ME);
  if (me.vehicles.length <= 1) return bad(res, 'Keep at least one vehicle on your account.');
  me.vehicles = me.vehicles.filter(v => v.id !== req.params.id); save(); res.json({ ok: true });
});
app.patch('/api/me/prefs', (req, res) => { Object.assign(db.prefs, req.body); save(); res.json(db.prefs); });

app.get('/api/lots', (req, res) => {
  expirePending();
  const f = String(req.query.type || '').toLowerCase();
  const map = { car: 'Car', motorbike: 'Motorbike', ev: 'EV', truck: 'Truck' };
  let lots = db.lots.filter(l => l.status !== 'Closed');
  if (map[f]) lots = lots.filter(l => l.vehicles.includes(map[f]));
  res.json(lots.map(lotSummary));
});
app.get('/api/lots/:id', (req, res) => {
  const lot = lotOf(req.params.id); if (!lot) return bad(res, 'Lot not found', 404);
  res.json({ ...lotSummary(lot), zones: lot.zones });
});
app.get('/api/lots/:id/slots', (req, res) => {
  expirePending();
  const lot = lotOf(req.params.id); if (!lot) return bad(res, 'Lot not found', 404);
  const from = req.query.arrival ? new Date(req.query.arrival).getTime() : nowMs();
  const to = from + (Number(req.query.hours) || 1) * 3600e3;
  const slots = db.slots.filter(s => s.lotId === lot.id).map(s => ({ code: s.code, zone: s.zone, type: s.type, state: slotState(s, from, to, ME) }));
  res.json({ zones: lot.zones.map(z => ({ name: z.name, rate: z.rate, free: slots.filter(s => s.zone === z.name && s.state === 'available').length })), slots });
});
app.post('/api/quote', (req, res) => { const q = quote(req.body); res.status(q.error && !q.subtotal ? 400 : 200).json(q); });

app.get('/api/reservations', (req, res) => {
  expirePending();
  const list = db.reservations.filter(r => r.customerId === ME).sort((a, b) => new Date(b.arrival) - new Date(a.arrival)).map(resView);
  res.json(list);
});
app.get('/api/reservations/:id', (req, res) => {
  expirePending();
  const r = db.reservations.find(x => x.id === req.params.id && x.customerId === ME);
  if (!r) return bad(res, 'Reservation not found', 404); res.json(resView(r));
});
app.post('/api/reservations', (req, res) => {
  expirePending();
  const { lotId, code, hours, vehicleId, promo } = req.body;
  db.reservations.forEach(r => { if (r.customerId === ME && r.status === 'pending' && r.lotId === lotId && r.code === code && r.id !== 'R-0418') r.status = 'cancelled'; });
  const lot = lotOf(lotId); const slot = lot && slotOf(lotId, code);
  if (!slot) return bad(res, 'Slot not found', 404);
  const arrival = new Date(req.body.arrival);
  if (isNaN(arrival) || arrival.getTime() < nowMs() - 15 * 60e3) return bad(res, 'Pick an arrival time that hasn’t passed.');
  const h = Math.max(1, Math.min(12, Number(hours) || 1));
  if (slotState(slot, arrival.getTime(), arrival.getTime() + h * 3600e3, ME) !== 'available') return bad(res, `Slot ${code} was just taken. Pick another slot.`, 409);
  const me = db.customers.find(c => c.id === ME);
  const veh = me.vehicles.find(v => v.id === vehicleId) || me.vehicles[0];
  const q = quote({ lotId, zone: slot.zone, hours: h, promo, arrival });
  if (q.error && promo) return bad(res, q.error);
  const r = { id: `R-${String(db.counters.res++).padStart(4, '0')}`, customerId: ME, lotId, code, arrival: arrival.toISOString(), hours: h, status: 'pending',
    amount: q.total, subtotal: q.subtotal, discount: q.discount, promo: q.promo ? q.promo.code : null, method: 'Pending', plate: veh.plate,
    createdAt: new Date().toISOString(), payBy: new Date(nowMs() + HOLD_MIN * 60e3).toISOString() };
  db.reservations.push(r); save(); res.status(201).json(resView(r));
});
app.post('/api/reservations/:id/pay', (req, res) => {
  expirePending();
  const r = db.reservations.find(x => x.id === req.params.id && x.customerId === ME);
  if (!r) return bad(res, 'Reservation not found', 404);
  if (r.status === 'expired') return bad(res, 'The 10-minute hold ran out. Start a new booking.', 410);
  if (r.status !== 'pending') return bad(res, 'This booking is already ' + r.status + '.');
  const method = req.body.method || 'KHQR';
  if (method === 'Cash at cashier') { r.method = method; save(); return res.json(resView(r)); }
  r.method = method; r.status = 'confirmed'; r.paidAt = new Date().toISOString();
  if (r.promo) { const c = db.coupons.find(x => x.code === r.promo); if (c) c.used++; }
  addPayment(r.id, method, r.amount); save(); res.json(resView(r));
});
app.post('/api/reservations/:id/cancel', (req, res) => {
  const r = db.reservations.find(x => x.id === req.params.id && x.customerId === ME);
  if (!r) return bad(res, 'Reservation not found', 404);
  if (!isActive(r)) return bad(res, 'This booking can’t be cancelled.');
  let refund = 0;
  if (r.status === 'confirmed' && new Date(r.arrival).getTime() - nowMs() >= 3600e3) { refund = round(r.amount * 0.8); addPayment(r.id, r.method, refund, 'Refunded'); }
  r.status = 'cancelled'; r.refund = refund; save(); res.json({ ...resView(r), refund });
});
app.post('/api/reservations/:id/arrive', (req, res) => {
  const r = db.reservations.find(x => x.id === req.params.id && x.customerId === ME);
  if (!r) return bad(res, 'Reservation not found', 404);
  if (r.status !== 'confirmed') return bad(res, r.status === 'pending' ? 'Pay for this booking before you arrive.' : 'This booking isn’t active.');
  let s = db.sessions.find(x => x.resId === r.id);
  if (!s) {
    s = { id: `T-${db.counters.ses++}`, resId: r.id, plate: r.plate, entryAt: new Date().toISOString(), exitAt: null, durMin: null, gate: 'Gate 1', status: 'Active', slot: r.code, hours: r.hours };
    db.sessions.unshift(s);
    const slot = slotOf(r.lotId, r.code); if (slot) { slot.status = 'occupied'; slot.updated = s.entryAt; }
  }
  save(); res.json(resView(r));
});
app.post('/api/reservations/:id/exit', (req, res) => {
  const r = db.reservations.find(x => x.id === req.params.id && x.customerId === ME);
  const s = r && db.sessions.find(x => x.resId === r.id);
  if (!s) return bad(res, 'No active parking session.', 404);
  if (s.status === 'Completed') return res.json({ ...resView(r), fee: s.fee || 0 });
  s.exitAt = new Date().toISOString(); s.durMin = null; s.status = 'Completed';
  const over = Math.max(0, durMin(s) - r.hours * 60 - GRACE_MIN);
  s.fee = over > 0 ? Math.ceil(over / 60) * 1.0 : 0;
  if (s.fee) addPayment(s.id, r.method, s.fee);
  r.status = 'completed';
  const slot = slotOf(r.lotId, r.code); if (slot) { slot.status = 'available'; slot.updated = s.exitAt; }
  save(); res.json({ ...resView(r), fee: s.fee });
});

// ---------- admin auth ----------
const tokens = new Map();
const cookie = req => Object.fromEntries((req.headers.cookie || '').split(';').map(s => s.trim().split('=')).filter(a => a[0]));
app.post('/api/admin/login', (req, res) => {
  const { username, password } = req.body || {};
  const ok = username === ADMIN_USER && password === ADMIN_PASS;
  db.logins.unshift({ id: 'l' + Date.now(), user: String(username || 'unknown').slice(0, 30), role: ok ? 'Admin' : 'Customer', ip: (req.ip || '').replace('::ffff:', '') || '127.0.0.1',
    at: new Date().toISOString(), device: (req.headers['user-agent'] || '').slice(0, 24) || 'Browser', result: ok ? 'Success' : 'Failed' });
  save();
  if (!ok) return bad(res, 'Wrong username or password.', 401);
  const t = crypto.randomBytes(24).toString('hex'); tokens.set(t, Date.now());
  res.setHeader('Set-Cookie', `sp_admin=${t}; HttpOnly; SameSite=Lax; Path=/; Max-Age=28800`);
  res.json({ ok: true, name: 'Admin' });
});
app.post('/api/admin/logout', (req, res) => { tokens.delete(cookie(req).sp_admin); res.setHeader('Set-Cookie', 'sp_admin=; Path=/; Max-Age=0'); res.json({ ok: true }); });
const admin = (req, res, next) => tokens.has(cookie(req).sp_admin) ? next() : bad(res, 'Sign in required', 401);
app.get('/api/admin/me', admin, (req, res) => res.json({ name: 'Admin' }));
app.use('/api/admin', (req, res, next) => req.path === '/login' ? next() : admin(req, res, next));

// ---------- admin API ----------
const custName = id => (db.customers.find(c => c.id === id) || {}).name || 'Walk-in guest';
app.get('/api/admin/dashboard', (req, res) => {
  expirePending();
  const total = db.slots.length;
  const st = db.slots.map(liveStatus);
  const avail = st.filter(s => s === 'Available').length, occ = st.filter(s => s === 'Occupied').length, resv = st.filter(s => s === 'Reserved').length, maint = st.filter(s => s === 'Maintenance').length;
  const revToday = revenueNow();
  const hist = db.revenue.history.map(([d, v], i, a) => [d, i === a.length - 1 ? round(revToday) : v]);
  const prevRev = hist.length >= 2 ? hist[hist.length - 2][1] : revToday;
  const revenueDelta = prevRev > 0 ? round((revToday - prevRev) / prevRev * 100) : 0;
  const zoneNames = [...new Set(db.slots.map(s => s.zone))];
  const zones = zoneNames.map(n => { const z = db.slots.filter(s => s.zone === n); const o = z.filter(s => liveStatus(s) !== 'Available').length; return [n, z.length ? Math.round(o / z.length * 100) : 0]; });
  const rc = k => db.reservations.filter(r => r.status === k).length;
  res.json({
    total, lots: db.lots.length, zones: db.lots.reduce((a, l) => a + l.zones.length, 0), available: avail, occupied: occ, reserved: resv, maintenance: maint,
    statusCounts: { Available: avail, Occupied: occ, Reserved: resv, Maintenance: maint },
    occupancy: total ? round((total - avail) / total * 100) : 0, revenueToday: revToday, revenueDelta, history: hist, zoneOcc: zones,
    live: db.sessions.slice(0, 5).map(s => sessionRow(s)),
    resCounts: { Pending: rc('pending'), Confirmed: rc('confirmed'), Completed: rc('completed'), Cancelled: rc('cancelled'), Expired: rc('expired') }
  });
});
function sessionRow(s) {
  const m = durMin(s);
  let status = s.status;
  if (status === 'Active' && s.hours && m > s.hours * 60 + GRACE_MIN) status = 'Overstay';
  return { id: s.id, plate: s.plate, entry: hhmm(s.entryAt), exit: s.exitAt ? hhmm(s.exitAt) : '—', gate: s.gate, dur: fmtDur(m), slot: s.slot, status };
}
// lots
app.get('/api/admin/lots', (req, res) => res.json(db.lots.map(l => {
  const total = db.slots.filter(s => s.lotId === l.id).length;
  const free = db.slots.filter(s => s.lotId === l.id && liveStatus(s) === 'Available').length;
  return { id: l.id, name: l.name, zones: l.zones.length, slots: total, hours: l.hours, rate: l.rate, status: l.status === 'Active' && free === 0 ? 'Full' : l.status, free };
})));
app.post('/api/admin/lots', (req, res) => {
  const { name, address, hours, rate, zones, slots } = req.body;
  if (!String(name || '').trim()) return bad(res, 'Enter a lot name.');
  const r = Number(String(rate).replace(/[^0-9.]/g, '')) || 1;
  const names = String(zones || 'Zone A').split(',').map(s => s.trim()).filter(Boolean);
  const total = Math.max(names.length, Math.min(500, parseInt(slots, 10) || 20));
  const id = String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') + '-' + crypto.randomBytes(2).toString('hex');
  const lot = { id, name: name.trim(), address: address || '', hours: hours || '06:00–22:00', status: 'Active', distance: 1 + Math.round(Math.random() * 40) / 10, vehicles: ['Car', 'Motorbike'], rate: r, zones: names.map(n => ({ name: n, rate: r })) };
  db.lots.push(lot);
  const base = 5000 + db.lots.length * 1000; let k = 0; const usedPfx = new Set();
  names.forEach((n, zi) => {
    const count = Math.floor(total / names.length) + (zi < total % names.length ? 1 : 0);
    let prefix = n.replace(/zone\s*/i, '').slice(0, 1).toUpperCase() || 'Z';
    if (usedPfx.has(prefix)) prefix = `${prefix}${zi + 1}-`;
    usedPfx.add(prefix);
    for (let i = 1; i <= count; i++) db.slots.push({ code: `${prefix}${String(i).padStart(2, '0')}`, lotId: id, zone: n, type: 'Standard', sensor: `S-${base + ++k}`, updated: new Date().toISOString(), status: 'available' });
  });
  save(); res.status(201).json(lot);
});
app.patch('/api/admin/lots/:id', (req, res) => {
  const l = lotOf(req.params.id); if (!l) return bad(res, 'Lot not found', 404);
  if (req.body.status) l.status = req.body.status; save(); res.json(l);
});
// slots
app.get('/api/admin/slots', (req, res) => {
  const q = String(req.query.q || '').toLowerCase();
  const lotId = req.query.lotId || '';
  let list = db.slots.map(s => ({ code: s.code, lotId: s.lotId, lot: lotOf(s.lotId).name, type: s.type, zone: s.zone, sensor: s.sensor, updated: hhmm(s.updated), status: liveStatus(s) }));
  if (lotId) list = list.filter(s => s.lotId === lotId);
  const counts = { Available: 0, Occupied: 0, Reserved: 0, Maintenance: 0 }; list.forEach(s => counts[s.status]++);
  if (req.query.status) list = list.filter(s => s.status === req.query.status);
  if (q) list = list.filter(s => (s.code + s.zone + s.sensor + s.type + s.lot).toLowerCase().includes(q));
  res.json({ counts, total: list.length, rows: list.slice(0, lotId ? 300 : 120) });
});
app.post('/api/admin/slots', (req, res) => {
  const { lotId, zone, code, type } = req.body;
  const lot = lotOf(lotId); if (!lot) return bad(res, 'Choose a lot.');
  if (!zoneOf(lot, zone)) return bad(res, 'Choose a zone.');
  const c = String(code || '').trim().toUpperCase(); if (!c) return bad(res, 'Enter a slot code.');
  if (slotOf(lotId, c)) return bad(res, `Slot ${c} already exists in this lot.`);
  const s = { code: c, lotId, zone, type: type || 'Standard', sensor: `S-${7000 + db.slots.length}`, updated: new Date().toISOString(), status: 'available' };
  db.slots.push(s); save(); res.status(201).json(s);
});
app.patch('/api/admin/slots/:lotId/:code', (req, res) => {
  const s = slotOf(req.params.lotId, req.params.code); if (!s) return bad(res, 'Slot not found', 404);
  if (['available', 'maintenance', 'occupied'].includes(req.body.status)) { s.status = req.body.status; s.updated = new Date().toISOString(); } save(); res.json(s);
});
// customers
app.get('/api/admin/customers', (req, res) => {
  const list = db.customers.map(c => ({ id: c.id, name: c.name, phone: c.phone, plate: c.plate || (c.vehicles && c.vehicles[0].plate), visits: c.visits, membership: c.membership }));
  const vehicles = db.customers.reduce((a, c) => a + (c.vehicles ? c.vehicles.length : 1), 0);
  const passes = db.customers.filter(c => ['Monthly Pass', 'VIP', 'Corporate'].includes(c.membership)).length;
  res.json({ stats: { customers: db.customers.length, vehicles, passes }, rows: list });
});
app.post('/api/admin/customers', (req, res) => {
  const { name, phone, plate, membership } = req.body;
  if (!String(name || '').trim()) return bad(res, 'Enter the customer’s name.');
  if (!String(plate || '').trim()) return bad(res, 'Enter a plate number.');
  const c = { id: 'c' + crypto.randomBytes(3).toString('hex'), name: name.trim(), phone: phone || '', plate: plate.trim().toUpperCase(), visits: 0, membership: membership || 'Regular' };
  db.customers.push(c); save(); res.status(201).json(c);
});
// reservations
app.patch('/api/admin/customers/:id', (req, res) => {
  const c = db.customers.find(x => x.id === req.params.id); if (!c) return bad(res, 'Customer not found.', 404);
  const clean = v => String(v == null ? '' : v).trim().replace(/\s+/g, ' ');
  const { name, phone, plate, visits, membership } = req.body;
  if (name !== undefined) { const n = clean(name); if (!n) return bad(res, 'Enter the customer’s name.'); if (n.length > 60) return bad(res, 'Keep the name under 60 characters.'); c.name = n; }
  if (phone !== undefined) { const p = clean(phone); if (p.length > 30) return bad(res, 'Keep the phone under 30 characters.'); c.phone = p; }
  if (plate !== undefined) {
    const p = clean(plate).toUpperCase(); if (!p) return bad(res, 'Enter a plate number.'); if (p.length > 20) return bad(res, 'Keep the plate under 20 characters.');
    const hasVeh = Array.isArray(c.vehicles) && c.vehicles.length;
    if (hasVeh) c.vehicles[0].plate = p;
    if ('plate' in c || !hasVeh) c.plate = p;
  }
  if (visits !== undefined) { const v = Number(visits); if (!Number.isInteger(v) || v < 0) return bad(res, 'Visits must be a whole number, 0 or more.'); c.visits = v; }
  if (membership !== undefined) { const m = clean(membership); if (!m) return bad(res, 'Choose or type a membership.'); if (m.length > 30) return bad(res, 'Keep the membership under 30 characters.'); c.membership = m; }
  save(); res.json(c);
});

const adminRes = r => ({ id: r.id, customer: custName(r.customerId), lot: lotOf(r.lotId).name.replace(/ (Lot|Parking|Garage)$/, ''), code: r.code, arrival: r.arrival, hours: r.hours, status: r.status[0].toUpperCase() + r.status.slice(1), amount: r.amount });
app.get('/api/admin/reservations', (req, res) => {
  expirePending();
  const rows = db.reservations.slice().sort((a, b) => b.id.localeCompare(a.id)).map(adminRes);
  const n = k => db.reservations.filter(r => r.status === k).length;
  res.json({ stats: { today: db.reservations.length, confirmed: n('confirmed'), pending: n('pending') }, rows });
});
app.post('/api/admin/reservations', (req, res) => {
  const { customerId, lotId, code, hours, arrival } = req.body;
  const lot = lotOf(lotId), slot = lot && slotOf(lotId, code), cust = db.customers.find(c => c.id === customerId);
  if (!cust) return bad(res, 'Choose a customer.'); if (!slot) return bad(res, 'Slot not found in that lot.');
  const a = new Date(arrival); if (isNaN(a)) return bad(res, 'Choose an arrival time.');
  const h = Math.max(1, Math.min(12, Number(hours) || 1));
  if (slotState(slot, a.getTime(), a.getTime() + h * 3600e3, null) !== 'available') return bad(res, `Slot ${code} isn’t available then.`, 409);
  const z = zoneOf(lot, slot.zone);
  const r = { id: `R-${String(db.counters.res++).padStart(4, '0')}`, customerId, lotId, code, arrival: a.toISOString(), hours: h, status: 'confirmed', amount: round(z.rate * h), subtotal: round(z.rate * h), discount: 0, method: 'Cash', plate: cust.plate || (cust.vehicles && cust.vehicles[0].plate) || '', createdAt: new Date().toISOString(), payBy: a.toISOString() };
  db.reservations.push(r); addPayment(r.id, 'Cash', r.amount); save(); res.status(201).json(adminRes(r));
});
app.patch('/api/admin/reservations/:id', (req, res) => {
  const r = db.reservations.find(x => x.id === req.params.id); if (!r) return bad(res, 'Not found', 404);
  if (['confirmed', 'cancelled', 'completed'].includes(req.body.status)) r.status = req.body.status; save(); res.json(adminRes(r));
});
// sessions
app.get('/api/admin/sessions', (req, res) => {
  const rows = db.sessions.map(sessionRow);
  res.json({ stats: { entries: db.sessions.length, exits: db.sessions.filter(s => s.status === 'Completed').length, overstay: rows.filter(r => r.status === 'Overstay').length }, rows });
});
app.post('/api/admin/sessions', (req, res) => {
  const plate = String(req.body.plate || '').trim().toUpperCase(); if (!plate) return bad(res, 'Enter a plate number.');
  const s = { id: `T-${db.counters.ses++}`, plate, entryAt: new Date().toISOString(), exitAt: null, durMin: null, gate: req.body.gate || 'Gate 1', status: 'Active', slot: req.body.slot || '—', hours: Number(req.body.hours) || 1 };
  db.sessions.unshift(s); save(); res.status(201).json(sessionRow(s));
});
app.patch('/api/admin/sessions/:id', (req, res) => {
  const s = db.sessions.find(x => x.id === req.params.id); if (!s) return bad(res, 'Not found', 404);
  if (req.body.action === 'exit') { s.exitAt = new Date().toISOString(); s.durMin = s.durMin != null ? s.durMin : null; s.status = 'Completed'; }
  save(); res.json(sessionRow(s));
});
// payments
app.get('/api/admin/payments', (req, res) => {
  const refunds = db.payments.filter(p => p.status === 'Refunded');
  const rows = db.payments.map(p => ({ ...p, time: hhmm(p.at) }));
  const rev = revenueNow();
  res.json({ stats: { revenue: rev, tx: db.payments.length, refunds: round(refunds.reduce((a, p) => a + p.amount, 0)), refundCount: refunds.length }, rows });
});
app.post('/api/admin/payments', (req, res) => {
  const amt = Number(req.body.amount); if (!(amt > 0)) return bad(res, 'Enter an amount greater than 0.');
  if (!String(req.body.ref || '').trim()) return bad(res, 'Enter a ticket or reservation reference.');
  const p = addPayment(req.body.ref.trim().toUpperCase(), req.body.method || 'Cash', amt); save(); res.status(201).json({ ...p, time: hhmm(p.at) });
});
// staff, users, coupons
app.get('/api/admin/staff', (req, res) => res.json({ stats: { total: db.staff.length, onShift: db.staff.filter(s => s.status === 'On shift').length, late: db.staff.filter(s => s.status === 'Late').length }, rows: db.staff }));
app.post('/api/admin/staff', (req, res) => {
  const { name, role, lot, shift } = req.body; if (!String(name || '').trim()) return bad(res, 'Enter the staff member’s name.');
  const s = { id: 'st' + crypto.randomBytes(3).toString('hex'), name: name.trim(), role: role || 'Cashier', lot: lot || 'All lots', shift: shift || '08:00–17:00', checkIn: '—', status: 'Off' };
  db.staff.push(s); save(); res.status(201).json(s);
});
app.patch('/api/admin/staff/:id', (req, res) => {
  const s = db.staff.find(x => x.id === req.params.id); if (!s) return bad(res, 'Not found', 404);
  if (req.body.action === 'checkin') { s.status = 'On shift'; s.checkIn = new Date().toTimeString().slice(0, 5); }
  if (req.body.action === 'checkout') { s.status = 'Off'; }
  save(); res.json(s);
});
app.get('/api/admin/users', (req, res) => res.json({ stats: { active: db.logins.filter(l => l.result === 'Success').length, roles: new Set(db.logins.map(l => l.role)).size, failed: db.logins.filter(l => l.result === 'Failed').length }, rows: db.logins }));
app.post('/api/admin/users', (req, res) => {
  const { user, role } = req.body; if (!/^[a-z0-9._-]{3,20}$/i.test(user || '')) return bad(res, 'Use 3–20 letters, numbers, dots or dashes for the username.');
  const l = { id: 'l' + Date.now(), user, role: role || 'Staff', ip: '—', at: 'Never', device: '—', result: 'Invited' }; db.logins.unshift(l); save(); res.status(201).json(l);
});
app.get('/api/admin/coupons', (req, res) => res.json({ stats: { active: db.coupons.filter(c => c.status === 'Active').length, redeemed: db.coupons.reduce((a, c) => a + c.used, 0), expiring: db.coupons.filter(c => c.status === 'Scheduled' || c.status === 'Expired').length }, rows: db.coupons }));
app.post('/api/admin/coupons', (req, res) => {
  const code = String(req.body.code || '').trim().toUpperCase(); const value = Number(req.body.value);
  if (!/^[A-Z0-9]{3,16}$/.test(code)) return bad(res, 'Use 3–16 letters or numbers for the code.');
  if (db.coupons.some(c => c.code === code)) return bad(res, 'That code already exists.');
  if (!(value > 0)) return bad(res, 'Enter a discount greater than 0.');
  const kind = req.body.kind || 'percent';
  const c = { id: code, code, kind, value, valid: req.body.valid || 'Open', used: 0, applies: 'All lots', status: 'Active' }; db.coupons.push(c); save(); res.status(201).json(c);
});
app.patch('/api/admin/coupons/:id', (req, res) => {
  const c = db.coupons.find(x => x.id === req.params.id); if (!c) return bad(res, 'Not found', 404);
  c.status = c.status === 'Active' ? 'Paused' : 'Active'; save(); res.json(c);
});
// operations: gate + cashier
app.post('/api/admin/gate/verify', (req, res) => {
  const t = String(req.body.ticket || '').trim().toUpperCase();
  const r = db.reservations.find(x => ticketNo(x) === t || x.id === t);
  const s = db.sessions.find(x => x.id === t);
  const entry = { at: new Date().toISOString(), text: '' };
  if (r) { entry.text = `Ticket ${ticketNo(r)} · ${r.plate} · slot ${r.code} · ${r.status}`; db.gateLog.unshift(entry); save();
    return res.json({ ok: r.status === 'confirmed', message: r.status === 'confirmed' ? `Valid. ${r.plate} → ${lotOf(r.lotId).name}, slot ${r.code}.` : `Ticket is ${r.status}. Don’t open the barrier.`, plate: r.plate }); }
  if (s) { entry.text = `Session ${s.id} · ${s.plate} · ${s.status}`; db.gateLog.unshift(entry); save(); return res.json({ ok: s.status !== 'Lost ticket', message: `Session ${s.id} for ${s.plate} is ${s.status.toLowerCase()}.`, plate: s.plate }); }
  res.status(404).json({ ok: false, error: 'No ticket found with that code.' });
});
app.post('/api/admin/gate/barrier', (req, res) => {
  const e = { at: new Date().toISOString(), text: req.body.note ? String(req.body.note).slice(0, 140) : `Barrier ${req.body.action === 'open' ? 'opened' : 'closed'} manually by operator` }; db.gateLog.unshift(e); db.gateLog = db.gateLog.slice(0, 30); save(); res.json(e);
});
app.get('/api/admin/gate/log', (req, res) => res.json(db.gateLog.slice(0, 8).map(e => ({ ...e, time: hhmm(e.at) }))));
app.get('/api/admin/cashier', (req, res) => {
  const sh = db.shift; const zones = ['Zone A', 'Zone B', 'Basement 1', 'VIP'].map(n => ({ name: n, status: (db.zoneStatus || { 'Zone A': 'Active', 'Zone B': 'Full', 'Basement 1': 'Active', VIP: 'Closed' })[n] || 'Active' }));
  res.json({ ...sh, expected: round(sh.float + sh.cashIn), zones });
});
app.post('/api/admin/cashier/shift', (req, res) => {
  const sh = db.shift;
  if (req.body.action === 'close') {
    const counted = Number(req.body.counted); if (isNaN(counted)) return bad(res, 'Enter the cash you counted.');
    sh.counted = counted; sh.open = false; sh.variance = round(counted - (sh.float + sh.cashIn));
  } else { sh.open = true; sh.counted = null; sh.variance = null; sh.cashIn = 0; sh.opened = new Date().toISOString(); }
  save(); res.json(sh);
});
app.post('/api/admin/cashier/refund', (req, res) => {
  const t = String(req.body.ticket || '').trim().toUpperCase();
  if (req.body.pin !== MANAGER_PIN) return bad(res, 'Manager PIN is incorrect.', 403);
  const r = db.reservations.find(x => ticketNo(x) === t || x.id === t); if (!r) return bad(res, 'No booking found for that ticket.', 404);
  if (r.status === 'cancelled' && r.refund) return bad(res, 'This booking was already refunded.');
  const refund = round(r.amount * 0.8); r.status = 'cancelled'; r.refund = refund; addPayment(r.id, r.method, refund, 'Refunded'); save();
  res.json({ refund, message: `Refunded $${refund.toFixed(2)} (80% of $${r.amount.toFixed(2)}) for ${ticketNo(r)}.` });
});
app.post('/api/admin/cashier/validate', (req, res) => {
  const f = findCoupon(req.body.code, 'central', Date.now());
  if (f.error) return res.status(400).json({ error: f.error });
  res.json({ message: `${f.coupon.code} is valid: ${f.coupon.kind === 'freeHours' ? f.coupon.value + ' free hours' : f.coupon.value + (f.coupon.kind === 'percent' ? '% off' : ' off')}.` });
});
app.patch('/api/admin/cashier/zone', (req, res) => {
  db.zoneStatus = db.zoneStatus || { 'Zone A': 'Active', 'Zone B': 'Full', 'Basement 1': 'Active', VIP: 'Closed' };
  const order = ['Active', 'Full', 'Closed']; const cur = db.zoneStatus[req.body.zone]; if (!cur) return bad(res, 'Unknown zone');
  db.zoneStatus[req.body.zone] = order[(order.indexOf(cur) + 1) % 3]; save(); res.json(db.zoneStatus);
});

// ---------- AI chat ----------
const AI_KEY = process.env.ANTHROPIC_API_KEY;
const AI_MODEL = process.env.AI_MODEL || 'claude-haiku-5-5';
function chatFacts() {
  expirePending();
  const lots = db.lots.map(l => { const s = lotSummary(l); return `${s.name} (${s.address}): ${s.state}, ${s.free}/${s.total} free, open ${s.hours}, ${l.zones.map(z => `${z.name} $${z.rate.toFixed(2)}/h`).join(', ')}`; });
  const mine = db.reservations.filter(r => r.customerId === ME && isActive(r)).map(r => `${r.id}: ${lotOf(r.lotId).name} slot ${r.code}, ${new Date(r.arrival).toLocaleString('en-GB')}, ${r.hours}h, ${r.status}`);
  const promos = db.coupons.filter(c => c.status === 'Active').map(c => c.code);
  return `Lots:\n${lots.join('\n')}\nActive promo codes: ${promos.join(', ') || 'none'}\nThis user's bookings:\n${mine.join('\n') || 'none'}`;
}
function basicReply(q) {
  const lots = db.lots.map(lotSummary);
  if (/price|rate|cost|how much|តម្លៃ/i.test(q)) return db.lots.map(l => `${l.name}: from $${Math.min(...l.zones.map(z => z.rate)).toFixed(2)}/hour`).join('\n');
  if (/free|available|space|slot|lot|near|ចំណត/i.test(q)) return lots.map(l => `${l.name}: ${l.state === 'Open' ? l.free + ' free' : l.state}`).join('\n');
  if (/cancel|refund/i.test(q)) return 'Cancel at least 1 hour before arrival to get 80% back. Open the ticket and tap "Cancel booking".';
  if (/pay|khqr|aba|wing/i.test(q)) return 'You can choose KHQR, ABA Pay, Wing, Card or Cash at cashier. Payments in this demo are simulated.';
  return 'Basic mode: ask me about prices, free spaces, payment or cancellation.';
}
let chatHits = [];
app.post('/api/chat', async (req, res) => {
  const msgs = (Array.isArray(req.body.messages) ? req.body.messages : []).slice(-9)
    .filter(m => m && ['user', 'assistant'].includes(m.role) && typeof m.content === 'string')
    .map(m => ({ role: m.role, content: m.content.slice(0, 1000) }));
  const last = msgs[msgs.length - 1];
  if (!last || last.role !== 'user' || !last.content.trim()) return bad(res, 'Type a message first.');
  chatHits = chatHits.filter(t => nowMs() - t < 60e3);
  if (chatHits.length >= 20) return bad(res, 'Too many messages. Wait a minute.', 429);
  chatHits.push(nowMs());
  if (!AI_KEY) return res.json({ reply: basicReply(last.content), mode: 'basic' });
  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST', signal: AbortSignal.timeout(30000),
      headers: { 'content-type': 'application/json', 'x-api-key': AI_KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: AI_MODEL, max_tokens: 1000, messages: msgs,
        system: `You are the SmartPark parking assistant, a school demo app. Answer briefly in plain text, in the user's language (English or Khmer). You cannot book, pay or cancel; tell the user which screen to use. Payments are simulated. Cancelling 1 hour or more before arrival refunds 80%. Use only these facts and say if you don't know.\n${chatFacts()}` })
    });
    if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
    const data = await r.json();
    res.json({ reply: data.content.filter(c => c.type === 'text').map(c => c.text).join('\n'), mode: 'ai' });
  } catch (e) { console.error('Chat error:', e.message); bad(res, 'The assistant is unavailable. Please try again.', 502); }
});

app.use('/api', (req, res) => bad(res, 'Not found', 404));
app.get('/app', (req, res) => res.sendFile(path.join(__dirname, 'public', 'app.html')));
app.get('/admin', (req, res) => res.sendFile(path.join(__dirname, 'public', 'admin', 'index.html')));
store.init().then(d => {
  db = d;
  app.listen(PORT, () => console.log(`SmartPark running → http://localhost:${PORT}\n  Customer app  /app\n  Admin console /admin`));
}).catch(e => { console.error('Failed to start:', e.message); process.exit(1); });
