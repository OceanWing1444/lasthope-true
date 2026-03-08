# LastHope - How to Use This Application

This file explains how to run and use the LastHope emergency payout application.

## 1. Prerequisites

- Node.js 20 or later
- pnpm
- Interledger test wallet credentials in `.env`
- Gemini API key in `.env`
- ClickHouse password in `.env`

## 2. Setup

From the project root:

```bash
pnpm install
```

Then edit `.env` and make sure this value is set:

- `CLICKHOUSE_PASSWORD=<your_password>`
- `GEMINI_API_KEY=<your_gemini_api_key>`

Optional but recommended checks:

- `APP_BASE_URL=http://localhost:3000`
- `PORT=3000`

## 3. Start the App

```bash
pnpm start
```

Open in browser:

- `http://localhost:3000`

## 4. Login and Roles

Default admin account (auto-created):

- Email: `admin@lasthope.local`
- Password: `admin123!`

Regular users can register from the home page.

## 5. User Flow

1. Register with:
- Name, city, email/password
- Wallet address URL (`https://...`)
- Latitude and longitude

2. Login and open dashboard.
3. Submit an incident with title + description.
4. App runs risk analysis based on:
- Incident text keywords
- Distance to configured danger zones
- Gemini AI severity and radius inference from the user report

5. If risk is high/critical, payout flow starts automatically:
- Incoming payment grant and incoming payment
- Quote grant and quote
- Interactive outgoing payment grant

AI also estimates:

- Severity
- Radius
- Estimated people in impact zone
- Suggested payout per person (minor units)

If you leave payout amount blank, the suggested per-person amount is used.

6. Click the approval link, approve in wallet, return to dashboard.
7. Click **Finalize** to continue grant and create outgoing payment.

Dashboard wallet overview shows:

- Available treasury balance
- Total donated
- Total paid out

## 7. Donation Flow

1. Open **Donate To Total Wallet** section in dashboard.
2. Enter amount and start donation approval.
3. Approve in wallet.
4. Click **Finalize** in donation queue.

The donation is added into the treasury wallet ledger.

## 6. Admin Flow

Admin can:

- Create danger zones
- View users
- See payout queue and statuses

## 8. Standalone P2P Script (Optional)

Run the direct grant flow script:

```bash
pnpm p2p
```

This script creates incoming payment, quote, interactive outgoing grant, then finalizes after consent.

## 9. Useful Endpoints

- `GET /api/health` - Health status
- `POST /api/auth/register` - Register user
- `POST /api/auth/login` - Login
- `POST /api/incidents` - Submit incident
- `GET /api/payouts` - View payouts
- `POST /api/payouts/:id/finalize` - Finalize payout
- `GET /api/donations` - View donations
- `POST /api/donations/start` - Start donation
- `POST /api/donations/:id/finalize` - Finalize donation

## 10. Troubleshooting

- If `pnpm start` fails on SQLite bindings, run:

```bash
pnpm rebuild better-sqlite3
```

- If ClickHouse auth fails, verify `CLICKHOUSE_PASSWORD` in `.env`.
- If grant finalization fails, generate a new approval URL by submitting a new incident.
