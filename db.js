// Tiny JSON-file database with seed data taken from the SmartPark design.
const fs = require('fs');
const path = require('path');
const FILE = path.join(__dirname, 'data', 'db.json');

const at = (h, m, dayOffset = 0) => {
  const d = new Date(); d.setDate(d.getDate() + dayOffset); d.setHours(h, m, 0, 0); return d.toISOString();
};

function makeSlots(lotId, base, zones, occupied, reserved, maint = []) {
  const slots = []; let n = 0;
  for (const z of zones) {
    for (let i = 1; i <= z.count; i++) {
      n++;
      const code = z.prefix.includes('-') ? `${z.prefix}${String(i).padStart(2, '0')}` : `${z.prefix}${String(i).padStart(2, '0')}`;
      slots.push({
        code, lotId, zone: z.name, type: z.type && i > z.count - (z.ev || 0) ? 'EV Charging' : (z.type || 'Standard'),
        sensor: `S-${base + n}`, updated: at(14, 20 + (n % 14)), status: 'available'
      });
    }
  }
  const step = (list, count, status) => {
    let placed = 0, i = 0;
    const stride = Math.max(2, Math.floor(slots.length / Math.max(count, 1)));
    while (placed < count && i < slots.length * 3) {
      const s = slots[(i * stride + (status === 'reserved' ? 1 : 0) + Math.floor(i / (slots.length / stride || 1))) % slots.length];
      if (s.status === 'available') { s.status = status; placed++; }
      i++;
    }
    let j = 0;
    while (placed < count && j < slots.length) { if (slots[j].status === 'available') { slots[j].status = status; placed++; } j++; }
  };
  step(slots, occupied, 'occupied');
  step(slots, reserved, 'reserved');
  for (const c of maint) { const s = slots.find(x => x.code === c); if (s) s.status = 'maintenance'; }
  return slots;
}

function seed() {
  const lots = [
    { id: 'central', name: 'Central Market Lot', address: '12 Street 118, Phnom Penh', hours: '06:00–22:00', status: 'Active', distance: 1.2, vehicles: ['Car', 'Motorbike'],
      zones: [{ name: 'Zone A', rate: 1.0 }, { name: 'Zone B', rate: 1.0 }, { name: 'Basement 1', rate: 1.0 }, { name: 'VIP', rate: 2.5 }] },
    { id: 'riverside', name: 'Riverside Parking', address: 'Sisowath Quay, Phnom Penh', hours: '24 hours', status: 'Active', distance: 2.4, vehicles: ['Car', 'EV'],
      zones: [{ name: 'Zone A', rate: 0.75 }, { name: 'Zone B', rate: 0.75 }] },
    { id: 'airport', name: 'Airport Road Garage', address: 'Airport Road, Phnom Penh', hours: '24 hours', status: 'Full', distance: 5.1, vehicles: ['Car', 'Truck'],
      zones: [{ name: 'Zone A', rate: 1.5 }, { name: 'Zone B', rate: 1.5 }, { name: 'VIP', rate: 3.0 }] },
    { id: 'campus', name: 'Campus Lot', address: 'Russian Blvd, Phnom Penh', hours: '07:00–21:00', status: 'Active', distance: 3.8, vehicles: ['Car', 'Motorbike', 'EV'],
      zones: [{ name: 'Zone A', rate: 0.5 }, { name: 'Zone B', rate: 0.5 }, { name: 'Zone C', rate: 0.5 }] }
  ];
  lots.forEach(l => l.rate = l.zones[0].rate);
  const slots = [
    ...makeSlots('central', 1000, [
      { name: 'Zone A', prefix: 'A', count: 20 }, { name: 'Zone B', prefix: 'B', count: 20 },
      { name: 'Basement 1', prefix: 'P', count: 14 }, { name: 'VIP', prefix: 'V', count: 6, type: 'VIP' }], 16, 2, []),
    ...makeSlots('riverside', 2000, [
      { name: 'Zone A', prefix: 'A', count: 30 }, { name: 'Zone B', prefix: 'B', count: 20, type: 'Standard', ev: 5 }], 40, 2),
    ...makeSlots('airport', 3000, [
      { name: 'Zone A', prefix: 'A', count: 50 }, { name: 'Zone B', prefix: 'B', count: 64 }, { name: 'VIP', prefix: 'VIP-', count: 6, type: 'VIP' }], 120, 0),
    ...makeSlots('campus', 4000, [
      { name: 'Zone A', prefix: 'A', count: 100 }, { name: 'Zone B', prefix: 'B', count: 100 }, { name: 'Zone C', prefix: 'C', count: 50 }], 166, 2)
  ];
  // Make airport fully taken (120 of 120)
  slots.filter(s => s.lotId === 'airport').forEach(s => s.status = 'occupied');
  const customers = [
    { id: 'c0', name: 'Chhat Borey', phone: '+855 12 345 678', membership: 'Regular', visits: 14, vehicles: [{ id: 'v1', plate: 'PP 2A-1234', type: 'Car' }, { id: 'v2', plate: 'PP 3C-5566', type: 'Motorbike' }] },
    { id: 'c1', name: 'Sokha Chan', phone: '+855 12 345 678', plate: 'PP 2A-1234', visits: 48, membership: 'Regular' },
    { id: 'c2', name: 'Dara Kim', phone: '+855 77 210 984', plate: 'PP 1C-8890', visits: 132, membership: 'Monthly Pass' },
    { id: 'c3', name: 'Srey Neang', phone: '+855 96 442 017', plate: 'PP 3B-4471', visits: 27, membership: 'VIP' },
    { id: 'c4', name: 'Vannak Sok', phone: '+855 10 778 305', plate: 'PP 2D-0098', visits: 9, membership: 'Regular' },
    { id: 'c5', name: 'Mony Heng', phone: '+855 15 604 221', plate: 'PP 5A-3305', visits: 210, membership: 'Corporate' },
    { id: 'c6', name: 'Bopha Lim', phone: '+855 11 903 556', plate: 'PP 4F-7712', visits: 3, membership: 'Blacklisted' }
  ];
  const R = (id, customerId, lotId, code, arrival, hours, status, amount, method, plate) =>
    ({ id, customerId, lotId, code, arrival, hours, status, amount, method, plate, subtotal: amount, discount: 0, createdAt: arrival, payBy: arrival });
  const reservations = [
    R('R-0417', 'c0', 'central', 'A07', at(14, 30), 2, 'confirmed', 2.0, 'KHQR', 'PP 2A-1234'),
    R('R-0418', 'c0', 'riverside', 'B03', at(9, 0, 1), 1, 'pending', 0.75, 'Pending', 'PP 2A-1234'),
    R('R-0415', 'c3', 'airport', 'VIP-02', at(13, 0), 4, 'confirmed', 12.0, 'ABA Pay', 'PP 3B-4471'),
    R('R-0409', 'c4', 'central', 'A12', at(10, 30), 3, 'completed', 3.0, 'Cash', 'PP 2D-0098'),
    R('R-0406', 'c5', 'campus', 'C21', at(9, 0), 2, 'cancelled', 1.0, 'KHQR', 'PP 5A-3305'),
    R('R-0401', 'c6', 'riverside', 'B09', at(8, 0), 1, 'expired', 0.75, 'Pending', 'PP 4F-7712'),
    (() => { const r = R('R-0390', 'c0', 'central', 'A12', at(18, 0, -25), 3, 'completed', 3.0, 'ABA Pay', 'PP 2A-1234'); return r; })()
  ];
  reservations[1].payBy = at(23, 59, 1); // keep seeded pending booking visible
  const S = (id, plate, h, m, exit, dur, gate, session, slot) =>
    ({ id, plate, entryAt: at(h, m), exitAt: exit ? at(exit[0], exit[1]) : null, durMin: dur, gate, status: session, slot });
  const sessions = [
    S('T-88213', 'PP 2A-1234', 14, 21, null, 12, 'Gate 1', 'Active', 'A07'),
    S('T-88209', 'PP 1C-8890', 14, 5, null, 28, 'Gate 2', 'Active', 'B14'),
    S('T-88197', 'PP 3B-4471', 13, 40, null, 53, 'Gate 1', 'Active', 'VIP-02'),
    S('T-88150', 'PP 2D-0098', 12, 10, null, 143, 'Gate 3', 'Overstay', 'B1-31'),
    S('T-88122', 'PP 5A-3305', 11, 52, [13, 32], 100, 'Gate 2', 'Completed', 'A19'),
    S('T-88101', 'PP 4F-7712', 11, 10, null, 203, 'Gate 1', 'Lost ticket', 'A03')
  ];
  const P = (id, ref, method, amount, h, m, status) => ({ id, ref, method, amount, at: at(h, m), status });
  const payments = [
    P('INV-5521', 'T-88122', 'ABA Pay', 2.0, 13, 32, 'Successful'), P('INV-5520', 'R-0417', 'KHQR', 2.0, 13, 10, 'Successful'),
    P('INV-5519', 'T-88118', 'Cash', 1.0, 13, 2, 'Successful'), P('INV-5518', 'R-0418', 'Wing', 0.75, 12, 48, 'Pending'),
    P('INV-5517', 'T-88104', 'Card', 3.5, 12, 31, 'Failed'), P('INV-5516', 'R-0406', 'KHQR', 1.6, 12, 5, 'Refunded')
  ];
  const staff = [
    { id: 'st1', name: 'Chenda Phal', role: 'Manager', lot: 'All lots', shift: '07:00–16:00', checkIn: '06:55', status: 'On shift' },
    { id: 'st2', name: 'Rattanak Oum', role: 'Cashier', lot: 'Central Market Lot', shift: '08:00–17:00', checkIn: '07:58', status: 'On shift' },
    { id: 'st3', name: 'Sopheak Dy', role: 'Gate Operator', lot: 'Riverside Parking', shift: '08:00–17:00', checkIn: '08:14', status: 'Late' },
    { id: 'st4', name: 'Kanha Pich', role: 'Security', lot: 'Airport Road Garage', shift: '22:00–06:00', checkIn: '—', status: 'Off' },
    { id: 'st5', name: 'Vichea Ly', role: 'Cashier', lot: 'Campus Lot', shift: '07:00–15:00', checkIn: '06:57', status: 'On shift' },
    { id: 'st6', name: 'Sreymom Ros', role: 'Gate Operator', lot: 'Central Market Lot', shift: '15:00–23:00', checkIn: '—', status: 'Off' }
  ];
  const logins = [
    { id: 'l1', user: 'admin', role: 'Admin', ip: '203.0.113.10', at: 'Today 14:02', device: 'Chrome, Windows', result: 'Success' },
    { id: 'l2', user: 'rattanak.o', role: 'Staff', ip: '203.0.113.24', at: 'Today 07:58', device: 'Cashier terminal', result: 'Success' },
    { id: 'l3', user: 'sokha.c', role: 'Customer', ip: '198.51.100.7', at: 'Today 14:18', device: 'Mobile app', result: 'Success' },
    { id: 'l4', user: 'unknown', role: 'Customer', ip: '198.51.100.93', at: 'Today 03:41', device: 'Android', result: 'Failed' },
    { id: 'l5', user: 'vannak.s', role: 'Customer', ip: '198.51.100.55', at: 'Yesterday 21:12', device: 'iPhone', result: 'Locked' },
    { id: 'l6', user: 'sopheak.d', role: 'Staff', ip: '203.0.113.31', at: 'Today 08:14', device: 'Gate tablet', result: 'Success' }
  ];
  const coupons = [
    { id: 'WELCOME10', code: 'WELCOME10', kind: 'percent', value: 10, valid: '01 Nov – 30 Nov', used: 142, applies: 'All lots', status: 'Active' },
    { id: 'MALL2H', code: 'MALL2H', kind: 'freeHours', value: 2, valid: '01 Nov – 31 Dec', used: 98, applies: 'Central Market Lot', lotId: 'central', status: 'Active' },
    { id: 'WEEKEND15', code: 'WEEKEND15', kind: 'percent', value: 15, valid: 'Sat – Sun', used: 82, applies: 'All lots', weekend: true, status: 'Active' },
    { id: 'NEWYEAR20', code: 'NEWYEAR20', kind: 'percent', value: 20, valid: '01 Jan – 07 Jan', used: 0, applies: 'All lots', status: 'Scheduled' },
    { id: 'OCT25', code: 'OCT25', kind: 'flat', value: 1, valid: '01 Oct – 31 Oct', used: 64, applies: 'Riverside Parking', lotId: 'riverside', status: 'Expired' }
  ];
  return {
    counters: { res: 419, ses: 88214, inv: 5522, ticket: 120 },
    lots, slots, customers, reservations, sessions, payments, staff, logins, coupons,
    revenue: { base: 1284 - 2.0 - 1.0, history: [['Sat', 1190], ['Sun', 960], ['Mon', 820], ['Tue', 910], ['Wed', 880], ['Thu', 1185], ['Fri', 1284]] },
    shift: { open: true, float: 50, cashIn: 142.5, counted: null, opened: at(7, 58) },
    gateLog: [], prefs: { notifications: true, language: 'English', payment: 'KHQR' }
  };
}

let db;
const USE_TIDB = !!process.env.TIDB_HOST;
let pool = null; // MySQL/TiDB connection pool (only when TIDB_HOST is set)

// Call once at startup. Returns the in-memory db object.
async function init() {
  if (USE_TIDB) {
    const mysql = require('mysql2/promise');
    pool = mysql.createPool({
      host: process.env.TIDB_HOST,
      port: Number(process.env.TIDB_PORT || 4000),
      user: process.env.TIDB_USER,
      password: process.env.TIDB_PASSWORD,
      database: process.env.TIDB_DATABASE || 'test',
      // TiDB Cloud requires an encrypted (TLS) connection
      ssl: process.env.TIDB_SSL === 'false' ? undefined : { minVersion: 'TLSv1.2', rejectUnauthorized: true },
      connectionLimit: 5,
      enableKeepAlive: true,
      connectTimeout: 15000
    });
    await pool.query(`CREATE TABLE IF NOT EXISTS app_state (
      id VARCHAR(32) NOT NULL PRIMARY KEY,
      data LONGTEXT NOT NULL,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )`);
    const [rows] = await pool.query("SELECT data FROM app_state WHERE id = 'main'");
    if (rows.length) db = JSON.parse(rows[0].data);
    else { db = seed(); await flush(); }
    console.log('Storage: TiDB');
  } else {
    try { db = JSON.parse(fs.readFileSync(FILE, 'utf8')); }
    catch { db = seed(); writeFile(); }
    console.log('Storage: local file data/db.json');
  }
  return db;
}

function writeFile() {
  try { fs.mkdirSync(path.dirname(FILE), { recursive: true }); fs.writeFileSync(FILE, JSON.stringify(db, null, 2)); }
  catch (e) { console.error('save failed', e.message); }
}

async function flush() {
  if (!db) return;
  if (!pool) return writeFile();
  try {
    await pool.query(
      "INSERT INTO app_state (id, data) VALUES ('main', ?) ON DUPLICATE KEY UPDATE data = VALUES(data)",
      [JSON.stringify(db)]
    );
  } catch (e) { console.error('save failed', e.message); }
}

let timer = null;
function persist() {
  if (timer) return;
  timer = setTimeout(() => { timer = null; flush(); }, 150);
}

// Save pending changes before the host stops the app (deploys, restarts).
async function shutdown() {
  if (timer) { clearTimeout(timer); timer = null; }
  await flush();
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

module.exports = { init, save: persist, get db() { return db; } };
