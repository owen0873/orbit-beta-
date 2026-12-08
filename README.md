# BLOOM

Revenue, customers, store, YouTube, banking and development activity in one place.
A React + TypeScript site (Vite) on Supabase, deployed on Vercel.

## Setup
1. **Database.** Supabase -> SQL Editor: run `migrations/0001` to `0007`, in order (once each). `0007` adds teams, invitations, Settings, account deletion and the YouTube clean-up.
2. **Settings.** Copy `.env.example` to `.env.local` and fill in your project URL and publishable key. The integrations need more settings (below).
3. `npm install`, then `npm run dev` -> http://localhost:5173 (this also serves the `/api` routes).
4. Sign up, then click **Explore with sample data**.
5. On the deployed site, open `/api/health`. It says what is set up and what to fix, and shows no secrets (see `docs/INTEGRATIONS.md`, section 1).

## Deploy
Vercel: import the repo, leave Root Directory empty, add the settings from `.env.example`, deploy. Settings only apply to a *new* deployment, so redeploy after changing them.

Uploading by hand on github.com: the "Upload files" page takes about 100 files at a time, and this project has more than that. Upload in two goes (`src`, `public` and the loose files first; then `api`, `migrations`, `docs` and `tests`). Only the last commit's Vercel build has to succeed.

## Connecting your tools
**Business -> Integrations.** Everything is read-only, and credentials are encrypted on the server and never reach the browser.

| Connect | BLOOM shows |
|---|---|
| Stripe | revenue, payments, subscriptions, refunds |
| Shopify | orders, customers, products, sales |
| GitHub | deployments, commits, build failures, development activity |
| YouTube | channel revenue, subscribers, growth |
| Barclays | account balances and transactions |

**`docs/INTEGRATIONS.md` has every setting and each provider's console steps.** In short: run migrations 0006 and 0007, add `SUPABASE_SERVICE_ROLE_KEY`, `BLOOM_ENCRYPTION_KEY` and `CRON_SECRET`, then add each provider's own settings as you need it. A provider that isn't set up says so in its Connect dialog.

## Team, account and sign-in
- **Overview** (first in the sidebar, and where you land) shows the headline numbers of everything you've connected, one row per source.
- **Settings** (bottom of the sidebar): rename the workspace; see who is in it; invite people with a private link; change roles; hand the workspace over; leave or delete it; change your password; delete your account. Every change goes through a checked database function, so the buttons aren't the only guard.
- **Invitations are links, not emails.** BLOOM has no email service, so the person inviting copies the link and sends it themselves. A link works once, only for the address it was made for, for 14 days.
- **Forgot password** sends Supabase's reset email. For it to land back on your site, set Supabase -> Authentication -> URL Configuration: *Site URL* = your address and add `<your address>/**` under *Redirect URLs*. Supabase's built-in email sender is for testing only (about 2 emails an hour, and only to your Supabase project's team), and it also sends sign-up confirmations, so add your own SMTP provider (Authentication -> SMTP) before anyone outside your team signs up.
- **CSV export** is on the Revenue, Customers, Store and Banking tables (up to 5,000 rows each, using the filters you've set).

## How it works
- **Reading data.** Pages call Postgres functions (`api_*`, migrations 0005 and 0006) straight from the browser. They run as the signed-in person, check workspace membership, and sit behind row-level security (`src/api/client.ts` maps each request to its function).
- **Connecting and syncing.** The browser can't hold provider secrets, so `/api` (Vercel functions at the repo root) does it: OAuth sign-ins and key checks, encrypted credentials, syncing, GitHub webhooks and the daily cron. The server writes through service-only database functions (`svc_*`, `ingest_*`). Layout: `api/_lib` (crypto, config, sync engine, endpoints), `api/_connectors` (one file per provider), `api/integrations/[...path].js`, `api/webhooks/[provider].js`, `api/cron.js`, `api/health.js`.
- **Freshness.** Connections refresh when someone has BLOOM open, from the daily cron (`vercel.json`), from GitHub webhooks, and on "Sync now". The same daily job deletes YouTube data when access has stayed withdrawn for 25 days (Google allows 30), and invitation records 30 days after they stop being usable. `docs/INTEGRATIONS.md` explains how to add a free outside scheduler.

## Sidebar
**Overview** sits above four parts (`src/layout/nav.ts`): **Business** (Revenue, Customers, Store, YouTube, Banking, Integrations), **Development** (Deployments, Build failures, Activity, Deploys beside revenue, Delivery rhythm), **News** and **Ads**.
Banking is for workspace owners and admins only. Ads is planned: its pages say so and show no numbers. Each part can be collapsed; the choice is remembered in the browser.
Pages never show invented numbers: when a tool isn't connected, KPIs show "—" and a banner says what to connect.

## News
The News pages read recent articles from several publishers' public RSS feeds and link to the originals.
Browsers can't read those feeds directly, so `api/news.js` fetches them, merges them and caches the answer for 5 minutes. It also runs under `npm run dev` and `npm run preview`.

To add a publisher: add its name to `PROVIDERS` and its feed address to a section in `api/_providers.js`, then give it a logo in `src/features/news/marks.ts`
(brand marks come from Simple Icons, CC0). `npm test` checks that the two sides agree.
Please follow each publisher's terms for their feeds; several allow personal, non-commercial use only.

## Tests and builds
- `npm test` runs the unit, page and server tests. The server tests run the real database functions (an in-memory Postgres) against mocked provider responses.
- `npm run build` type-checks and builds.

## Not in this version
- Ads (Campaigns, Spend & returns, Audiences).
- The five connectors are tested against mocked provider responses, not live accounts, so connect one provider at a time and check its page.
- Barclays goes through Enable Banking, whose free tier covers personal accounts only (details in `docs/INTEGRATIONS.md`).
