# Connecting BLOOM to Stripe, Shopify, GitHub, YouTube and Barclays

| Connect | BLOOM shows | Where | How it connects | Server settings it needs |
|---|---|---|---|---|
| **Stripe** | revenue, payments, subscriptions, refunds | Revenue, Customers | paste a read-only *restricted key* | none |
| **Shopify** | orders, customers, products, sales | Store, Customers, Revenue | approve BLOOM's app, or use your own app / admin token | `SHOPIFY_CLIENT_ID`, `SHOPIFY_CLIENT_SECRET` (for the approve-the-app way only) |
| **GitHub** | deployments, commits, build failures, development activity | Development (5 pages) | install the BLOOM GitHub App, or a read-only token | the GitHub App settings (6) |
| **YouTube** | channel revenue, subscribers, growth | YouTube | sign in with Google | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` |
| **Barclays** | account balances, transactions | Banking (owners and admins only) | open banking, through Enable Banking | `ENABLEBANKING_APP_ID`, `ENABLEBANKING_PRIVATE_KEY` |

Everything is **read-only**. BLOOM cannot move money, change a store, or push code. Secrets are stored encrypted on the server and never reach the browser.

You can set providers up one at a time. A provider that isn't set up shows as "not set up on this BLOOM server yet" in its Connect dialog, and nothing else is affected.

---

## 1. One-time setup (do this first)

1. **Database.** Supabase → SQL Editor → paste all of `migrations/0006_integrations.sql` → Run, then do the same with `migrations/0007_team_and_account.sql`. (Needs 0001–0005 already run. Both are safe to run again. 0007 adds teams, invitations, account deletion and the YouTube clean-up; without it those buttons say which script to run.)
2. **Make two secrets.** Easiest, no terminal: run this in the Supabase SQL Editor and copy the two values it returns:
   ```sql
   select encode(gen_random_bytes(32), 'base64') as bloom_encryption_key,
          encode(gen_random_bytes(32), 'hex')    as cron_secret;
   ```
   (Or in a terminal: `openssl rand -base64 32` for `BLOOM_ENCRYPTION_KEY`, `openssl rand -hex 32` for `CRON_SECRET`.)
3. **Add the settings in Vercel.** Project → Settings → Environment Variables. Add each one for **Production** (and Preview if you use it), then **redeploy** (Deployments → ⋯ → Redeploy). Settings only take effect on a new deployment.
4. **Check.** Open `<your address>/api/health` in a browser. It lists what is working and, under `problems`, exactly what to fix (a missing setting, a script not yet run, a missing `CRON_SECRET`). It shows no secrets, only yes/no answers and the *names* of missing settings, and it is safe to leave public. A good answer starts `"status":"ok"`; `"degraded"` means it works but something optional is off; `"down"` means connecting can't work yet (and the page answers with HTTP 503, so an uptime monitor such as UptimeRobot's free plan can watch it). A healthy answer is cached for 30 seconds. BLOOM → Integrations says the same thing if the server isn't fully set up: *"Missing: …"*.

> Back up `BLOOM_ENCRYPTION_KEY` somewhere safe (a password manager). If it's lost or changed, saved connections can't be decrypted and every provider has to be reconnected. Nothing else is lost.

### The addresses you'll paste into provider consoles

For this deployment (swap the domain if you add a custom one, and set `APP_URL` to match, see below):

| Used by | Address |
|---|---|
| App / homepage URL | `https://orbit-beta-olive.vercel.app` |
| Shopify redirect | `https://orbit-beta-olive.vercel.app/api/integrations/callback__shopify` |
| GitHub callback | `https://orbit-beta-olive.vercel.app/api/integrations/callback__github` |
| GitHub webhook | `https://orbit-beta-olive.vercel.app/api/webhooks/github` |
| Google redirect | `https://orbit-beta-olive.vercel.app/api/integrations/callback__youtube` |
| Enable Banking redirect | `https://orbit-beta-olive.vercel.app/api/integrations/callback__barclays` |

The pattern is always `<your address>/api/integrations/callback__<provider>` (two underscores: Vercel only passes one path segment to a function, so the route is written as one). For local testing add the same paths on `http://localhost:5173`.

---

## 2. Settings (environment variables)

Only `VITE_…` settings are public (they are shipped to the browser). **Everything else is secret: never give a secret a `VITE_` name.**

### Needed for everything

| Setting | Value | Where it comes from |
|---|---|---|
| `VITE_SUPABASE_URL` | `https://xxxx.supabase.co` | already set. The server reads it too (`SUPABASE_URL` overrides it if you set both) |
| `VITE_SUPABASE_ANON_KEY` | publishable (or anon) key | already set |
| `SUPABASE_SERVICE_ROLE_KEY` | the project's **secret** key (`sb_secret_…`), or the legacy `service_role` key | Supabase → Project Settings → API Keys. **Server only.** It can read everything, so never put it in front-end code |
| `BLOOM_ENCRYPTION_KEY` | 32 random bytes, base64 or hex | `openssl rand -base64 32` |
| `CRON_SECRET` | 32+ random characters | `openssl rand -hex 32`. Vercel Cron sends it automatically; see "Keeping data fresh" |
| `APP_URL` | *optional.* `https://orbit-beta-olive.vercel.app` | The address people use to open BLOOM, with no trailing slash. If unset, BLOOM uses the project's production URL from Vercel. **Set it if you have more than one address** (for example a custom domain and `*.vercel.app`): sign-in cookies only work on the address the person started from, so always connect accounts from the address `APP_URL` names |

### Shopify (only for the "approve BLOOM's app" way)

| Setting | Value |
|---|---|
| `SHOPIFY_CLIENT_ID`, `SHOPIFY_CLIENT_SECRET` | from your app in the Shopify Dev Dashboard (section 3b) |
| `SHOPIFY_READ_ALL_ORDERS` | optional. `true` only after Shopify has approved the `read_all_orders` scope for your app. Without it Shopify only lets BLOOM see the last 60 days of orders |
| `SHOPIFY_API_VERSION` | optional. Default `2026-04`; BLOOM uses Shopify's GraphQL Admin API |

### GitHub (for the GitHub App way)

| Setting | Value |
|---|---|
| `GITHUB_APP_ID` | the app's numeric App ID |
| `GITHUB_APP_SLUG` | the last part of `github.com/apps/<slug>` |
| `GITHUB_APP_PRIVATE_KEY` | the downloaded `.pem`. Paste it whole (with the BEGIN/END lines). If the box squashes the line breaks, write them as `\n`, or paste the file base64-encoded (`base64 -w0 key.pem`). All three work |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | the app's OAuth client ID and a client secret |
| `GITHUB_WEBHOOK_SECRET` | the secret you typed into the app's webhook settings. Without it live updates are off (GitHub is still checked every few minutes) |
| `GITHUB_MAX_REPOS` | optional. Most repositories BLOOM follows per installation. Default 30 |

### YouTube

| Setting | Value |
|---|---|
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | from a Google Cloud OAuth client (section 3d) |

### Barclays

| Setting | Value |
|---|---|
| `ENABLEBANKING_APP_ID` | the application ID (a UUID) from Enable Banking |
| `ENABLEBANKING_PRIVATE_KEY` | the `.pem` Enable Banking made for that application (same pasting rules as the GitHub key) |
| `ENABLEBANKING_API_URL` | optional. Default `https://api.enablebanking.com` |

---

## 3. Provider by provider

### 3a. Stripe (no server settings)

1. Stripe Dashboard → **Developers → API keys → Create restricted key**.
2. Set **Read** on: *Charges and Refunds*, *Customers*, *Subscriptions*, *Invoices*, *Products*. Leave everything else at **None**.
3. Create it and copy the key (starts `rk_live_`).
4. BLOOM → Integrations → **Stripe → Connect**, paste it.

BLOOM checks the key before saving it. A normal secret key (`sk_…`) is refused on purpose (it could change your account), and a key missing a permission says which one.
Test-mode keys (`rk_test_…`) work too; that connection is named "Stripe (test mode)".
First import: the last two years of payments, refunds, customers and subscriptions. After that, BLOOM re-reads whatever changed (and the last two days again, to catch late changes).
To cut BLOOM off completely, disconnect it in BLOOM **and** delete or roll the key in Stripe. Stripe doesn't let a restricted key revoke itself.

### 3b. Shopify

There are three ways, because Shopify changed how new stores get API access. The Connect dialog offers all of them.

**Way 1: approve BLOOM's app** (needs the two settings above). You make one app in Shopify's Dev Dashboard and anyone you give access to can install it with one click.
1. [dev.shopify.com](https://dev.shopify.com/dashboard) → **Create app** (inside the organisation that owns your store).
2. In the app's version settings: *App URL* = your address; *Redirect URLs* = the Shopify redirect above; leave "Embed app in Shopify admin" **off**.
3. Scopes: `read_orders`, `read_customers`, `read_products`. Release the version.
4. Orders and customers include personal details, so Shopify wants you to declare **protected customer data access** for the app (Dev Dashboard → your app → API access requests). Do this before connecting.
5. Copy the **Client ID** and **Secret** (app Settings) into `SHOPIFY_CLIENT_ID` and `SHOPIFY_CLIENT_SECRET`, then redeploy.
6. BLOOM → Shopify → Connect → **Install BLOOM on your store**, type `your-store.myshopify.com`, approve.
   - A store in the *same Shopify organisation* as the app can install it straight away. For someone else's store, the app needs **custom distribution** (Dev Dashboard → Distribution) or an App Store listing. Otherwise they use way 2.
7. Older than 60 days: Shopify only shares 60 days of orders unless the app has the `read_all_orders` scope, which Shopify approves separately. Once it does, add `SHOPIFY_READ_ALL_ORDERS=true`, redeploy and reconnect. The Shopify connection card on the Integrations page says when history is limited.

**Way 2: the store owner's own app** (no server settings). They create an app in *their* Dev Dashboard with the three scopes, install it on their store, and paste the **store address, Client ID and Client secret** into BLOOM. BLOOM trades them for short-lived access tokens itself (Shopify only allows this for an app and a store in the same organisation).

**Way 3: an Admin API token** (no server settings). Only for stores that already have a custom app: paste its `shpat_…` token. Shopify no longer lets new stores create these.

Syncs: products first, then orders (with their customers), paging through Shopify's GraphQL Admin API. Cancelled and test orders stay out of the sales figures.

### 3c. GitHub

**GitHub App way (recommended: live updates, no expiring tokens).** GitHub → Settings → Developer settings → GitHub Apps → **New GitHub App**.

| Field | Value |
|---|---|
| Name | anything unique, e.g. `BLOOM (yourname)`. The slug it gets is `GITHUB_APP_SLUG` |
| Homepage URL | your address |
| Callback URL | the GitHub callback above |
| Request user authorization (OAuth) during installation | **tick** (leave *Setup URL* empty) |
| Webhook → Active | **tick** |
| Webhook URL | the GitHub webhook address above |
| Webhook secret | a long random string. Same value as `GITHUB_WEBHOOK_SECRET` (`openssl rand -hex 32`) |
| Repository permissions (all **Read-only**) | Actions, Contents, Deployments, Metadata, Pull requests |
| Organization permissions | Members: **Read-only** (used to check you're an owner of an organisation before it can be connected) |
| Subscribe to events | Deployment, Deployment status, Pull request, Push, Release, Workflow run (installation events always arrive) |
| Where can it be installed | *Any account* if you'll connect organisations; *Only on this account* if it's just your own repositories |

After creating it: copy the **App ID**, the **Client ID**, click *Generate a new client secret*, and *Generate a private key* (a `.pem` downloads). Put them in the settings above and redeploy.
Then BLOOM → GitHub → Connect → sign in, choose the account and repositories.

- Only the **owner** of a personal account, or an **owner/admin of an organisation**, can connect it.
- **Deployments** are GitHub Deployments (this includes deployments that Vercel and similar tools report to GitHub) plus workflow runs named like *deploy*, *release*, *publish*, *production*. Other workflow runs are **builds**; failed ones are the build failures.
- First import covers the last 90 days. After that, GitHub's webhook delivers new runs, commits and pull requests within seconds; BLOOM also re-checks, at most every 10 minutes, whenever someone has it open.
- Repositories added to the installation later appear on the next check. Integrations → *Repositories* lets you switch tracking off for any repository.

**Token way (no server settings).** Settings → Developer settings → Personal access tokens → *Fine-grained tokens*. Pick the repositories; **Read-only** on Metadata, Contents, Actions, Pull requests, Deployments. Paste it into BLOOM. No live updates (checked every 10 minutes), and the token expires on the date you chose, after which BLOOM asks you to reconnect.

### 3d. YouTube

1. [Google Cloud console](https://console.cloud.google.com) → create a project (e.g. "BLOOM").
2. **APIs & Services → Library**: enable **YouTube Data API v3** and **YouTube Analytics API**.
3. **OAuth consent screen / Google Auth Platform**: user type **External**; app name BLOOM; your support email. Under *Data access / Scopes* add:
   `…/auth/youtube.readonly`, `…/auth/yt-analytics.readonly`, `…/auth/yt-analytics-monetary.readonly`.
4. **Publish the app** (Audience → *Publish app*, so its status is **In production**). **Don't skip this.** While the app is in *Testing*, Google makes the connection stop working after 7 days. An unpublished-verification app is fine for your own use: Google shows a one-time "unverified app" warning that you click through (Advanced → continue), and it is capped at 100 users.
5. **Credentials → Create credentials → OAuth client ID → Web application.** Authorised redirect URI = the Google redirect above (add the localhost one for local testing). Copy the client ID and secret into `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, then redeploy.
6. BLOOM → YouTube → Connect → pick the Google account that **owns the channel** (a brand channel appears in Google's account chooser) and leave all three boxes ticked.

BLOOM shows subscribers, views, watch time and subscriber growth, and **estimated revenue** (Analytics API) when the channel is in the YouTube Partner Program; otherwise the page says revenue isn't available. If YouTube hides your subscriber count, BLOOM can't show it and says so. Daily numbers cover the last two years; the last 10 days are re-read each time because YouTube revises them.

### 3e. Barclays (through Enable Banking)

Barclays has no public API of its own. BLOOM uses **Enable Banking**, a licensed open-banking provider. You approve read-only access in Barclays' own app or website (BLOOM never sees your bank login), for up to **180 days**, then approve again. BLOOM shows a banner as the end approaches.

1. Sign in at [enablebanking.com](https://enablebanking.com) (email link) → Control Panel → **API applications → Add a new application**.
2. Environment: **Production**. Name: BLOOM (customers see this at Barclays). *Redirect URL* = the Enable Banking redirect above. Fill the contact email, privacy and terms links with your own details.
3. Register. Your browser generates the private key and downloads `<application-id>.pem`. **Keep it:** Enable Banking doesn't store it. The ID in the file name is `ENABLEBANKING_APP_ID`; the file's contents are `ENABLEBANKING_PRIVATE_KEY`.
4. The new application starts **Inactive**. Click **Activate by linking accounts** and approve your Barclays account there. The application is then active in *restricted* mode.
5. Add the two settings in Vercel and redeploy.
6. BLOOM → Barclays → Connect → choose Personal or Business → approve at Barclays → pick the accounts to share.

**Read this before relying on it.** Enable Banking's free, restricted mode is meant for *personal, non-commercial use of your own accounts*: it can only read accounts you linked in step 4, and their terms don't allow business accounts or commercial use without a separate agreement and pricing from them. So in practice:
- your own personal Barclays accounts: free, works;
- a business Barclays account, or letting other people connect theirs through BLOOM: needs an agreement with Enable Banking first (BLOOM's code is the same either way).
BLOOM can't change this. If it doesn't suit, leave the two settings empty and Barclays stays "not set up".

Behaviour: balances and booked transactions only. The first connect imports as much history as Barclays allows (up to two years) straight away, because banks only allow that while the approval is fresh. After that BLOOM refreshes at most every 6 hours (UK rules limit unattended bank access to about four times a day). Charts of balance over time are worked backwards from the latest balance and the transactions, and are labelled as estimates.

---

## 4. Keeping data fresh

BLOOM refreshes a connection when it's due, triggered by any of these:

1. **Someone has BLOOM open.** The app asks the server to refresh anything due, and keeps going until a large first import is finished. This is the main driver.
2. **Daily cron.** `vercel.json` has `/api/cron` once a day (Vercel's free Hobby plan allows one run per day). It calls the same refresh for every workspace. Vercel sends `Authorization: Bearer <CRON_SECRET>` itself once `CRON_SECRET` exists in the project.
3. **GitHub webhook** (GitHub App only): runs, deployments, commits and pull requests arrive within seconds.
4. **Sync now** on a connection card.
5. **Optional: a free outside pinger** if you want fresh data while nobody has BLOOM open. Call `GET <your address>/api/cron` with the header `Authorization: Bearer <CRON_SECRET>` every 15–60 minutes. For example, a [cron-job.org](https://cron-job.org) job with that header, or this GitHub Actions workflow (save as `.github/workflows/bloom-refresh.yml` in your repo, then add repository secrets `BLOOM_URL` = your address and `CRON_SECRET`):
   ```yaml
   name: Refresh BLOOM
   on:
     schedule: [{ cron: "*/20 * * * *" }]
     workflow_dispatch:
   jobs:
     refresh:
       runs-on: ubuntu-latest
       steps:
         - run: curl --fail-with-body -sS -H "Authorization: Bearer ${{ secrets.CRON_SECRET }}" "${{ secrets.BLOOM_URL }}/api/cron"
   ```
   (GitHub may run scheduled workflows late, and pauses them after 60 days without repository activity.)

| | Refreshes when older than | "Sync now" again after | First import |
|---|---|---|---|
| Stripe | 15 min | 30 s | 2 years |
| Shopify | 15 min | 30 s | 2 years (60 days of orders without `read_all_orders`) |
| GitHub | 10 min (instant with the App) | 30 s | 90 days |
| YouTube | 3 h | 5 min | 2 years of daily figures |
| Barclays | 6 h | 1 h | up to 2 years |

**Clean-ups the daily job does** (this is why `CRON_SECRET` matters even if you never use an outside pinger):
- **YouTube data when access is withdrawn.** If someone removes BLOOM from their Google account, the YouTube connection shows *Needs attention* with a date. If it isn't reconnected within **25 days**, the daily job deletes what it imported (Google's rules allow 30). Reconnecting earlier keeps everything. `/api/health` reports `youtube_cleanup: "overdue"` if this ever falls behind.
- **Old invitations**, 30 days after they were used, cancelled or expired.

A sync that can't finish in one go (big stores, long histories) saves its place and carries on at the next opportunity; the connection shows *Importing* until it's done. If a provider says "slow down", BLOOM waits as long as it asks. A failed sync keeps the last good data and shows what went wrong on the connection card.

---

## 5. Who can do what

- **Connect, disconnect, sync now, choose repositories:** workspace **owners and admins**. Members see the data.
- **Banking** (balances, transactions) is visible to owners and admins only, in the menu and in the database.
- Demo workspaces can't connect real accounts.
- One provider account can feed one BLOOM workspace at a time (disconnect it first to move it).
- **Disconnect** stops syncing and deletes BLOOM's copy of the credentials straight away, and revokes access at Google and at Barclays. You choose whether to keep or remove the imported data. For Stripe, Shopify and GitHub also remove BLOOM at the provider (roll the Stripe key, remove the Shopify app, uninstall the GitHub App).

### Teams and roles

Manage them in **Settings** (bottom of the sidebar). Every change is checked inside the database, not just hidden in the page.

| Role | Can |
|---|---|
| **Owner** (one per workspace) | everything: invite admins, change anyone's role, hand the workspace over, delete it |
| **Admin** | connect and disconnect services, see banking, rename the workspace, invite and manage members and viewers |
| **Member** | see everything except banking, and log expenses |
| **Viewer** | see everything except banking |

- **Invitations are links.** BLOOM doesn't send email: the person inviting copies the link (shown once) and sends it themselves. A link works once, only when the invited address signs in or signs up, for 14 days. Making a new link for the same address cancels the old one. A workspace holds up to 50 people, counting open invitations.
- **Deleting a workspace** disconnects each service first (asking it to cut BLOOM off, and deleting what was imported). If any can't be disconnected, nothing is deleted.
- **Deleting an account** needs every workspace you own to be deleted or handed over first. Demo workspaces go with it.

## 6. Security notes

- Credentials are encrypted with AES-256-GCM (key derived from `BLOOM_ENCRYPTION_KEY`, each secret tied to its own connection) and stored in a table browsers cannot read. Only the server, with the service key, can. The browser only ever sees a hint such as `rk_live_…abcd`.
- Sign-in redirects carry a signed, 10-minute `state` that is also tied to the person, the workspace and a one-time cookie, so a link can't be replayed or used for someone else's workspace.
- GitHub webhooks are only accepted with a valid `X-Hub-Signature-256`. Cron only accepts the exact `CRON_SECRET`.
- Every connection is read-only by design, and BLOOM refuses a Stripe key that isn't restricted.
- Logs never contain keys or tokens.

## 7. Running it on your own computer

`npm run dev` also serves the `/api` routes, reading the same settings from `.env.local` (the file is ignored by git; never upload it). Put the server settings in it alongside the two `VITE_` ones, and add the `http://localhost:5173/...` callback addresses to the provider consoles. GitHub can't reach `localhost` for webhooks, so live updates only work on the deployed site.

## 8. If something goes wrong

| You see | Why | Fix |
|---|---|---|
| *This BLOOM server isn't fully set up yet. Missing: …* | a required setting isn't in Vercel (or no redeploy since adding it) | add it, redeploy |
| *The page could not be found* when connecting | the site's `api` folder and `src` folder are from different uploads (the page asks for an address the server doesn't have) | upload both again from the same zip set, wait for the Vercel build, hard refresh |
| *BLOOM's database needs migration 0006* | migration not run | run `migrations/0006_integrations.sql` |
| Provider tile says it's not set up on this server | that provider's settings are missing | add the settings listed in section 2 |
| *That sign-in link expired or didn't match* | took over 10 minutes, or started on a different address than `APP_URL` | start again from the address in `APP_URL` |
| *redirect_uri mismatch* (on Google, GitHub or Shopify's page) | the redirect in the provider console isn't exactly the address in section 1 | copy it again, including `https://` and no trailing slash |
| Stripe: *can't read Invoices (or another permission)* | the restricted key is missing a permission | edit the key in Stripe, set it to Read, paste again |
| Shopify: *rejected the request … protected customer data* | the app hasn't declared protected customer data access | Dev Dashboard → API access requests |
| Shopify: only 60 days of orders | `read_all_orders` not approved or `SHOPIFY_READ_ALL_ORDERS` unset | see 3b step 7 |
| GitHub: *Only the owner … can connect it* | you aren't an owner/admin of that account | ask an owner, or use a token |
| GitHub: nothing arrives live | webhook secret or URL wrong, or repo has no workflows/deployments | GitHub → app → *Advanced → Recent Deliveries* shows each attempt and why it failed |
| YouTube works for a week, then stops | the Google app is still in *Testing* | publish it (3d step 4), then reconnect |
| YouTube: *didn't let BLOOM stay connected* | Google remembers an earlier grant without a refresh token | remove BLOOM at myaccount.google.com/permissions, connect again |
| YouTube: revenue missing | channel isn't monetised, or the revenue box was unticked | reconnect and tick all three boxes |
| Barclays: *permission has ended* | the 180 days are up (or you revoked it) | Connect Barclays again |
| Barclays: connect fails right after approving | the account isn't linked to your Enable Banking application (restricted mode), or the key doesn't match the application ID | link it (3e step 4); re-check `ENABLEBANKING_APP_ID` / private key |
| *Needs attention* on a card | the provider stopped accepting BLOOM's access | **Reconnect** on the card; the message says why |

If a provider changes its API, connecting or syncing can fail with that provider's own message. The messages are shown as received (shortened), which is usually enough to see what to adjust.

## 8b. Sign-in emails (password reset, confirmation)

These come from Supabase, not from BLOOM. In Supabase → Authentication → **URL Configuration**:
- **Site URL**: `https://orbit-beta-olive.vercel.app` (your `APP_URL`). Without it, reset links point to `localhost`.
- **Redirect URLs**: add `https://orbit-beta-olive.vercel.app/**`.

Supabase's built-in email sender is for testing only: Supabase says it allows about 2 emails an hour (which "can change without notice") and refuses to deliver to anyone who isn't on your Supabase project's team. That covers password resets and sign-up confirmations alike, so **before anyone outside your own team signs up or resets a password, add an SMTP provider** under Authentication → **SMTP Settings** (many have a free tier; the limit then becomes 30 an hour by default).

| You see | Why | Fix |
|---|---|---|
| Reset or confirmation email never arrives | the built-in sender only delivers to your Supabase project's team, at about 2 an hour; or the address has no account (BLOOM says the same either way, on purpose) | add SMTP; check spam |
| Reset link opens the landing page or localhost | Site URL / Redirect URLs not set | set them as above |
| *That reset link has expired or was already used* | links work once and for a short time | ask for a new one on the sign-in page |
| *The database is missing a BLOOM function. Run migrations/0007…* | the team script hasn't been run | run it |
| An invitation says it *can't be used* | expired, cancelled, already used, or replaced by a newer link | make a new one in Settings → Invite someone |
| An invitation says *Wrong account* | signed in with a different address than the one invited | sign out, then sign in or sign up with the invited address |

## 9. What's not included yet

- **Ads** (Campaigns, Spend & returns, Audiences) are still "planned". Nothing there is real data.
- **Invitation emails.** There is no email service, so invitations are links the inviter sends. (Adding one means choosing a sender, such as Resend or your own SMTP, and verifying a domain.)
- Stripe Connect platforms (many sub-accounts) and multi-store Shopify Plus setups aren't specially handled; connect each account separately.
- GitHub: only the default branch's commits are counted; repositories added to an installation later show up on the next check, not instantly.
- Barclaycard and other banks aren't offered; Barclays only.
- The five connectors were tested against recorded/mocked provider responses (so the logic, storage, permissions and schedules are tested), but **not against live accounts**. The first real connection of each provider may reveal a detail the mocks didn't, so connect one at a time and check its page.
