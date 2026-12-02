# BLOOM front end (direct mode)

The site talks straight to Supabase. There is no separate server to run.

## Setup
1. Supabase -> SQL Editor: run `migrations/0001` to `0004` (once), then `migrations/0005_direct_api.sql`.
2. Copy `.env.example` to `.env.local` and fill in your project URL and publishable key.
3. `npm install` then `npm run dev` -> http://localhost:5173
4. Sign up, click **Explore with sample data**.

## Deploy
Vercel: import the repo, leave Root Directory empty, add the two `VITE_` variables, deploy.

## How it works
`src/api/client.ts` turns each request into a call to a Postgres function (`api_*`, from migration 0005).
Functions run as the signed-in user, check workspace membership, and sit behind row-level security.

## Sidebar
Four parts, each with subsections (`src/layout/nav.ts`): **Business** (Revenue, Customers, Integrations), **Development**, **News** and **Ads**.
Development and Ads are planned: their pages say so and show no numbers. Each part can be collapsed; the choice is remembered in the browser.

## News
The News pages read recent articles from several publishers' public RSS feeds and link to the originals.
Browsers can't read those feeds directly, so `api/news.js` (a Vercel function, folder `api/` at the repo root) fetches them, merges them and caches the answer for 5 minutes.
It also runs under `npm run dev` and `npm run preview`.

To add a publisher: add its name to `PROVIDERS` and its feed address to a section in `api/_providers.js`, then give it a logo in `src/features/news/marks.ts`
(brand marks come from Simple Icons, CC0). `npm test` checks that the two sides agree.
Please follow each publisher's terms for their feeds; several allow personal, non-commercial use only.

## Not in this version
Connecting Stripe, webhooks and background sync need server code and secrets, so they are disabled. The demo workspace covers everything else.

`npm test` runs the unit tests. `npm run build` type-checks and builds.
