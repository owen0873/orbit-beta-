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

## Not in this version
Connecting Stripe, webhooks and background sync need server code and secrets, so they are disabled. The demo workspace covers everything else.

`npm test` runs the unit tests. `npm run build` type-checks and builds.
