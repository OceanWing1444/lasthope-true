# LastHope Emergency Payout Demo

End-to-end demo app with:

- Interledger Open Payments SDK grant flow (incoming payment, quote, interactive outgoing grant, continuation, outgoing payment)
- SQLite temporary auth + profile + incident + admin system
- AI-style danger-zone risk analysis to trigger payout workflow
- Gemini AI severity + impact radius estimation from incident input
- Gemini AI recommendation for payout per person in affected radius
- ClickHouse event sync for payout analytics
- Web UI for register/login, incident submission, approval, and payout finalization
- Wallet overview widget showing total payout amount in dashboard
- Donation flow so users can fund the treasury wallet
- Standalone peer-to-peer transfer script using your provided Interledger test wallet credentials

## What Is Already Wired

Your provided Interledger values are preloaded in `.env`:

- `OPEN_PAYMENTS_KEY_ID=ce70e63d-76c0-40a1-9f1e-89ad83f8a63c`
- `OPEN_PAYMENTS_PRIVATE_KEY=<provided private key>`
- `OPEN_PAYMENTS_PUBLIC_KEY=<provided public key>`
- `OPEN_PAYMENTS_CLIENT_WALLET_ADDRESS_URL=https://ilp.interledger-test.dev/dgnsgr`
- `OPEN_PAYMENTS_TREASURY_WALLET_ADDRESS_URL=https://ilp.interledger-test.dev/dgnsgr`

You still need to add:

- `CLICKHOUSE_PASSWORD` in `.env`
- `GEMINI_API_KEY` in `.env`
- Receiver wallet addresses for each demo user account (entered during registration)

## Install

1. Install Node.js 20+
2. Install dependencies:

```bash
pnpm install
```

## Run Web App

```bash
pnpm start
```

Open:

- `http://localhost:3000`

Default admin account (auto-created):

- Email: `admin@lasthope.local`
- Password: `admin123!`

## Run Standalone P2P Script

This reproduces the direct script flow using grants and interactive approval.

```bash
pnpm p2p
```

Optional env vars for standalone script:

- `P2P_SENDING_WALLET_ADDRESS_URL`
- `P2P_RECEIVING_WALLET_ADDRESS_URL`
- `P2P_AMOUNT_MINOR`
- `P2P_CALLBACK_PORT`

## How Payout Works In This App

1. User submits incident with location + description.
2. Risk analyzer scores report using danger-zone proximity, emergency keywords, and Gemini severity/radius inference.
3. If risk is `high` or `critical`, backend starts Interledger flow:
   - grant for incoming payment on receiver wallet
   - create incoming payment
   - grant for quote on treasury wallet
   - create quote
   - create interactive outgoing payment grant
4. UI shows approval URL.
5. User/admin opens approval URL and accepts grant.
6. Wallet redirects to callback endpoint with `interact_ref`.
7. User clicks Finalize in dashboard.
8. Backend continues grant and creates outgoing payment.
9. Event stream is written to SQLite audit table and ClickHouse table.

## Wallet Amount On Dashboard

Dashboard now shows a wallet overview based on payout ledger totals:

- available treasury balance (completed donations - completed payouts)
- total donated amount
- total paid out amount

This is derived from payout transactions stored by the app.

## Donation Flow

Any user can donate to the shared treasury wallet:

1. Open dashboard and use **Donate To Total Wallet**.
2. Enter donation amount and start the donation grant.
3. Approve the wallet interaction URL.
4. Click **Finalize** in the donations queue.

The app records donation status and includes completed donations in treasury balance.

## AI Payout Allocation

When an incident is submitted, Gemini estimates:

- disaster severity (1-10)
- impact radius (km)
- estimated people affected in radius
- recommended payout per person (minor units)

If user does not manually enter payout amount, the app uses AI recommended payout per person as the payout amount for that incident request.

## ClickHouse Schema

The backend auto-creates:

- Database: `lasthope` (or `CLICKHOUSE_DATABASE`)
- Table: `payout_events`

Each event includes:

- timestamp
- event_type
- user_id
- incident_id
- payout_request_id
- status
- amount_minor
- asset_code
- details (JSON string)

## API Summary

- `POST /api/auth/register`
- `POST /api/auth/login`
- `GET /api/me`
- `PUT /api/profile`
- `POST /api/incidents`
- `GET /api/incidents`
- `GET /api/payouts`
- `POST /api/payouts/:id/finalize`
- `GET /api/interledger/callback/:payoutRequestId`
- `POST /api/admin/danger-zones` (admin)
- `GET /api/admin/users` (admin)

## Security Note

The demo `.env` includes a private key so you can run quickly. Rotate keys before any real deployment and never commit real secrets.

## 3-Laptop Demo Guide

Use `docs/DEMO-3-LAPTOP.md`.
