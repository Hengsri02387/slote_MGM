# SmartPark

Smart parking management built from the SmartPark Figma design: a **customer web app** and an **admin console**, served by a Node.js + Express backend.

## Run it

```bash
npm install
npm start
```

Open http://localhost:3000

| Page | URL |
|---|---|
| Landing page | `/` |
| Customer app (mobile-first) | `/app` |
| Admin console | `/admin`  (login: `admin` / `admin123`) |

Set `PORT`, `ADMIN_USER`, `ADMIN_PASS` as environment variables to change them.
Data is stored in `data/db.json` (created on first run) unless TiDB variables are set (see below). Run `npm run reset` to restore the sample data.

## What works

**Customer app** – live lot availability and vehicle filters, lot map, slot picker by zone and time, promo codes
(`WELCOME10`, `MALL2H`, `WEEKEND15`), 10-minute payment hold, KHQR / ABA Pay / Wing / card / cash,
ticket, navigate to slot, "I've arrived" parking session with live timer, overtime fee, 80% refund on early cancellation,
reservations history, saved vehicles.

**Admin console** – dashboard, lots & zones, smart slots (sensor status, maintenance), customers, reservations,
entry/exit sessions, payments, staff, users & login history, promotions, plus a gate-operator console
(ticket verification, barrier log, alerts) and a cashier console (shift reconciliation, manager-PIN refunds, mall validation, zone toggles).
Everything the customer app does shows up in the admin console immediately.

## Notes

- Payments are a demo: no real money moves. Plug a real gateway into `POST /api/reservations/:id/pay`.
- The customer app uses one demo account (Chhat Borey). Add customer login before going public.
- The default admin password and manager PIN (`1234`) are demo values. Set `ADMIN_PASS` and `MANAGER_PIN` for any real deployment.
- Storage is a JSON file, fine for a demo. Swap `db.js` for SQLite or Postgres for production.

## Structure

```
server.js        REST API (customer + admin)
db.js            JSON-file store and seed data
public/
  index.html     landing page
  app.html       customer app   (js/customer.js, css/app.css)
  admin/         admin console  (js/admin.js, css/admin.css)
  css/base.css   design tokens, buttons, pills, sheets
  js/common.js   fetch + UI helpers
```

## TiDB Cloud (permanent storage for hosting)

Set these environment variables on your host (Render, etc.). When `TIDB_HOST` is set, data is saved in TiDB instead of the JSON file.

| Variable | Example |
|---|---|
| `TIDB_HOST` | `gateway01.ap-southeast-1.prod.aws.tidbcloud.com` |
| `TIDB_PORT` | `4000` |
| `TIDB_USER` | `xxxxxxxx.root` |
| `TIDB_PASSWORD` | your password |
| `TIDB_DATABASE` | `test` |

The table `app_state` is created automatically on first start. Never commit these values to GitHub.
