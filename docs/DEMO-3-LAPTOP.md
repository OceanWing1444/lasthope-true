# 3-Laptop Demo Plan

## Goal

Demonstrate full emergency payout lifecycle with 3 machines:

- Laptop A: server + admin console + payout approval operator
- Laptop B: user 1 (high-risk incident)
- Laptop C: user 2 (normal-risk incident)

## Step 1: Prepare Laptop A (Host)

1. Connect all laptops to same network.
2. On Laptop A, set `.env`:
   - `APP_BASE_URL=http://<LAPTOP_A_LOCAL_IP>:3000`
   - `CLICKHOUSE_PASSWORD=<your_clickhouse_password>`
3. Run:

```bash
pnpm install
pnpm start
```

4. Verify health:

- `http://<LAPTOP_A_LOCAL_IP>:3000/api/health`

## Step 2: Open UI On All Laptops

On Laptop A, B, and C, open:

- `http://<LAPTOP_A_LOCAL_IP>:3000`

## Step 3: Create User Accounts

1. Laptop B registers `user1` with:
   - wallet address URL from Interledger test wallet account #1
   - location near a configured danger zone (or add one from admin)
2. Laptop C registers `user2` with:
   - wallet address URL from Interledger test wallet account #2
   - location away from danger zones
3. Laptop A logs in as admin:
   - `admin@lasthope.local`
   - `admin123!`

## Step 4: Optional - Add Custom Danger Zone (Admin)

From admin panel on Laptop A, create a danger zone around Laptop B coordinates with high severity (8-10).

## Step 5: Trigger Incidents

1. Laptop B submits incident using emergency wording (example: flood, fire, injury).
   - Should produce `high` or `critical` risk.
   - Payout row appears with approval URL.
2. Laptop C submits a mild report.
   - Should stay at low/medium and no payout trigger.

## Step 6: Approve Grant Interaction

1. Click `Open approval` for Laptop B payout.
2. Login/approve grant in Interledger wallet page.
3. After redirect callback, status changes to `callback_received` or `ready_to_finalize`.

## Step 7: Finalize Payment

1. In payout queue, click `Finalize`.
2. Status should move to `completed`.
3. Incident status should move to `paid`.

## Step 8: Verify Analytics

- In app: check payout queue and incident history.
- In ClickHouse: query events in `lasthope.payout_events`.

Example SQL:

```sql
SELECT ts, event_type, user_id, incident_id, payout_request_id, status
FROM lasthope.payout_events
ORDER BY ts DESC
LIMIT 50;
```

## Demo Talking Points

- Grant-based authorization protects outgoing payment creation.
- User location + danger zones drive payout eligibility.
- Each payout transition is auditable in SQLite and ClickHouse.
- Interactive wallet consent still exists even in emergency flow.
