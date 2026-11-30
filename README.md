# ORBIT backend (FastAPI) – Stage 1: foundation

## Install
    python -m venv .venv && source .venv/bin/activate      # Windows: .venv\Scripts\activate
    pip install -r requirements-dev.txt
    cp .env.example .env                                    # then fill it in (see comments in the file)

## Database
Run `migrations/0001_orbit_core.sql`, then `0002_tracking_and_sync.sql`, in the Supabase SQL editor
(or `psql "$DATABASE_URL" -f ...`). Both are safe to run twice.

## Run
    uvicorn app.main:app --reload --port 8000
    # http://localhost:8000/healthz   (API docs at /docs outside production)

## Test
Use a throwaway database whose name contains "test" (the suite refuses anything else):
    createdb orbit_test
    export TEST_DATABASE_URL=postgresql://postgres:password@127.0.0.1:5432/orbit_test
    pytest -q
Without TEST_DATABASE_URL, the database tests are skipped and the unit tests still run.

## Deploy on Render
Build command: `pip install -r requirements.txt`
Start command: `uvicorn app.main:app --host 0.0.0.0 --port $PORT`
Set every variable from `.env.example` in the Render dashboard. Set ENVIRONMENT=production
(this hides /docs). Use a paid instance so webhooks are not delayed by cold starts.

## Rules every later stage follows
- Every workspace route depends on `workspace_ctx` / `require_role` (app/deps.py).
- Webhooks: verify signature -> `store_event` -> return 2xx; processing happens in `process_pending`.
- Credentials are encrypted with `get_secret_box()` and stored in `integration_secrets` only.

---
# Stage 2: Stripe

Run migration `0003_stripe_account_uniqueness.sql` too (one Stripe account may feed only one workspace).

## What it does
- **Connect** a business's Stripe account with read-only OAuth. No customer secret is stored: data calls use your platform key plus a `Stripe-Account` header.
- **Webhooks** (`POST /webhooks/stripe`) keep payments, refunds, customers and subscriptions in step. Signature checked on the raw body, duplicates dropped, failures retried.
- **History sync** runs on connect and on demand; safe to run repeatedly.
- **ORBIT's own billing** has its own endpoint (`/webhooks/stripe-platform`), secret and schema (`billing.*`), so it can never mix with a business's revenue.

## Endpoints
| Method and path | Who | Purpose |
|---|---|---|
| GET `/workspaces/{id}/integrations` | member | list connections and status |
| POST `/workspaces/{id}/integrations/stripe/connect` | owner/admin | returns the Stripe authorize URL |
| GET `/integrations/stripe/callback` | Stripe redirect | finishes the connection, starts the first sync |
| POST `/workspaces/{id}/integrations/{iid}/sync` | owner/admin/member | manual refresh (202; 409 if one is running) |
| GET `/workspaces/{id}/integrations/{iid}/sync-runs` | member | recent sync history |
| DELETE `/workspaces/{id}/integrations/{iid}?delete_data=true` | owner/admin | disconnect; optionally erase imported data |
| POST `/webhooks/stripe`, `/webhooks/stripe-platform` | Stripe | signed webhooks |

## Setting up Stripe (test mode first)
1. Create a Stripe account, switch to **Test mode**, and activate **Connect** (Dashboard > Connect). Choose "Platform or marketplace".
2. Connect > Settings > OAuth: copy the **client ID** (`ca_...`) and add the redirect URI `http://localhost:8000/integrations/stripe/callback` (later your Render URL).
3. Developers > API keys: copy the **secret key** (`sk_test_...`).
4. Fill `.env`: `STRIPE_SECRET_KEY`, `STRIPE_CONNECT_CLIENT_ID`, `BACKEND_PUBLIC_URL`, `FRONTEND_ORIGIN`.
5. Test webhooks locally with the Stripe CLI (https://docs.stripe.com/stripe-cli):
       stripe login
       stripe listen --forward-connect-to localhost:8000/webhooks/stripe
   It prints a `whsec_...` secret. Put it in `STRIPE_CONNECT_WEBHOOK_SECRET` and restart the server.
6. In production, create two webhook endpoints in the Dashboard: one on "Connected accounts" pointing at `/webhooks/stripe`, one on "Your account" pointing at `/webhooks/stripe-platform`. Select these events for the first: `customer.created`, `customer.updated`, `customer.deleted`, `customer.subscription.created|updated|deleted|paused|resumed`, `charge.succeeded|updated|failed|pending|captured`, `refund.created|updated|failed`, `account.application.deauthorized`.

## Honest limits (read before trusting numbers)
- Tests use payloads built from Stripe's documented shapes, not captured live events. Check real events with the Stripe CLI in test mode (`stripe trigger charge.succeeded` etc.) before relying on production figures.
- Subscription value is the **list price before discounts or coupons**. Usage-based and tiered prices can't be priced from the plan alone: they are flagged `mrr_is_estimate: false` and counted as 0.
- Disputes/chargebacks are not tracked yet. Payments without a Stripe customer (guest checkout) count as revenue but aren't attached to a customer.
- Amounts are stored per currency. Mixing currencies in one total would be wrong, so reporting (Stage 3) must group by currency.
- Product names for subscription payments are best-effort (plan name, else the invoice line text).
- Webhook processing runs inside the API process (fine for one instance). Use a dedicated worker if you scale out.

---
# Stage 3: Revenue intelligence

Read endpoints work for any workspace member. All amounts are integers in the currency's smallest unit (cents).
Common query parameters: `from` / `to` (YYYY-MM-DD, UTC, both inclusive; default last 30 days, max ~3 years),
`currency` (defaults to the workspace's biggest; currencies are never added together), `source`, `product` (`Other` = no product).

| Endpoint (under `/workspaces/{id}`) | What it returns |
|---|---|
| `GET /revenue/status` | currencies available, whether Stripe is connected, last sync, demo flag (use for "not connected" screens) |
| `GET /revenue/summary` | gross, refunds, net revenue, expenses, net profit, payments, paying customers, average revenue per customer, MRR and ARR, plus the same figures for a comparison period (`compare=previous_period \| previous_year \| none`) and percent change |
| `GET /revenue/timeseries` | zero-filled day/week/month buckets (`interval`, default chosen from the range) with growth vs the previous bucket. Monthly buckets give monthly comparisons |
| `GET /revenue/breakdown?by=product \| source \| type` | revenue split with shares; the long tail is rolled into "Everything else" |
| `GET /revenue/mrr`, `GET /revenue/mrr-history` | current MRR/ARR (active subscriptions only; trialing and past-due shown separately) and a monthly MRR estimate with new and churned MRR |
| `GET /revenue/forecast?months=3` | straight-line projection with an approximate 80% range, or `available: false` with the reason |
| `GET /revenue/transactions`, `GET /revenue/transactions/{tx_id}` | searchable, filterable, cursor-paged history (newest first) and a detail view |
| `GET/POST /expenses`, `DELETE /expenses/{id}` | manual expenses (members and up can write; viewers can read) |

## How the numbers are defined
- **Net revenue** = succeeded payments minus succeeded refunds. Refunds count on the day the refund happened, not the day of the original payment. Failed and pending items never count.
- **Net profit** = net revenue minus manually entered expenses. When you filter by source or product, expenses and profit are returned as `null`: expenses can't be attributed to a product.
- **Average revenue per customer** only uses payments linked to a customer. Guest checkouts count in revenue but not here.
- **Growth / change** is `null`, never a made-up figure, when there is nothing to compare against.
- **MRR** is list price before discounts. History is an **estimate** from each subscription's start and end dates: upgrades, downgrades, pauses and failed payments aren't visible, and trials count from the subscription start.
- **Forecast** is a trend line through complete months only (it ignores the current month) and needs 3 months of revenue.
- Dates and months are UTC. There is no currency conversion.

## Also in this release
- Fix to Stage 2: a subscription now only gets an end date when it has actually ended. Stripe stamps a cancellation date when cancellation is *requested*, even though the customer keeps paying until the period ends.

---
# Stage 4: Customer intelligence

**Run migration `0004_customer_rollup_v2.sql`** (after 0001-0003). It also recalculates the cached totals for existing data.
What it fixes: the old cached "lifetime spend" added different currencies into one number. Spend is now stored per currency
(`spend_by_currency`), each customer gets `acquired_at`, and a customer with several subscriptions shows the best status (active beats canceled).

All endpoints are read-only and open to any workspace member, under `/workspaces/{id}/customers`.
Counts of people ignore currency. Money figures take `?currency=` and are never mixed.

| Endpoint | What it returns |
|---|---|
| `GET /summary?from&to&compare&currency` | total, new, active, paying, returning, churned, churn rate, retention rate, lapsed customers, average spend per customer, plus the previous period, percent change and lifetime value |
| `GET /growth?interval` | per bucket: new customers, subscribers lost, net change, running total |
| `GET /new-vs-returning?interval` | paying customers per bucket, split into first-time and returning |
| `GET /retention?months=12` | cohort table: customers by month of first purchase, and how many paid again 1, 2, 3... months later |
| `GET /segments?by=status\|value` | segments with customer counts and revenue share (subscribers, trial, former subscribers, repeat buyers, single purchase; or top 10% / next 40% / bottom 50% by spend) |
| `GET /` | the customer table. Search `q` (name, email, Stripe id); filters `status`, `min_spend`, `max_spend`, `inactive_days`, `has_purchases`; sort `name\|email\|first_purchase\|spend\|purchases\|last_activity\|created`; `limit` / `offset`; returns `total` |
| `GET /{customer_id}` | profile: spend per currency, subscriptions, latest 20 transactions, activity timeline |

## Definitions (also at the top of `services/metrics/customers.py`)
- **Customer**: someone with a successful payment or a (non-incomplete) subscription. Stripe contacts who never bought are *leads*: they appear in the table (`has_purchases=false`) but not in the counts.
- **New**: became a customer in the range. **Active**: paid in the range or had a running subscription at any point in it. **Returning**: paid in the range and became a customer before it.
- **Churned**: subscribed when the range started and has no running subscription when it ends. **Churn rate** = churned / subscribed at the start. The growth chart counts anyone whose last subscription ended in each bucket, so its totals can be a little higher.
- **Retention rate**: of customers who paid in the previous period (same length, just before), the share who paid again in this one. This works for one-time buyers too.
- **Lapsed**: a customer with no running subscription whose last payment was over 90 days before the end of the range.
- **Lifetime value**: *historical* = net spend of everyone who paid in this currency / how many of them. *Predicted* = average monthly revenue per active subscriber / monthly churn over the last 3 complete months. It only appears with at least 20 subscriber-months of history and at least one cancellation, otherwise `predicted_reason` says why.

## Limits
- "Paying customers" and averages only count payments linked to a customer. Guest checkouts are in revenue but not here.
- Retention cohorts and "new vs returning" use payments, so a customer on a free trial who hasn't paid yet isn't in them.
- Cached totals refresh after every webhook event and every sync. If you ever import data by hand, run `select refresh_customer_rollup('<workspace id>', null);`.

---

# Running the backend with the front end

1. **Migrations**: run every file in `migrations/` in order (`0001` … `0004`). All are safe to run twice.
2. **Env**: in `.env`, `FRONTEND_ORIGIN` must be exactly the URL the front end is served from (`http://localhost:5173` locally, your Vercel URL in production, no trailing slash). It drives CORS and the Stripe return redirect. `FRONTEND_INTEGRATIONS_PATH` stays `/integrations` (the front end has a route for it).
3. **Start**: `uvicorn app.main:app --reload --port 8000`.

## Try it with demo data (local only)
    python scripts/seed_demo.py --create-local-user      # local test database only: makes a stub user
    # or, against a real Supabase user of yours:  python scripts/seed_demo.py --user-id <uuid>
    python scripts/dev_token.py <user-uuid>              # prints a 12h login token (needs SUPABASE_JWT_SECRET)

Paste the token into the front end's `.env.local` as `VITE_DEV_TOKEN`. The seeded workspace is flagged `is_demo`:
every screen shows a "Demo data" banner and the API refuses edits to it. The seed script refuses non-local databases unless `--allow-remote`.

## Keeping the front end in step
The front end's types are generated from this API. After changing a route or schema:
    python scripts/export_openapi.py ../frontend/openapi.json
    (in the front end)  npm run gen:api && npm run typecheck
