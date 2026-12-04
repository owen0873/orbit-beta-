-- BLOOM migration 0006: the integrations back end (Stripe, Shopify, GitHub, YouTube, Barclays).
-- Requires 0001-0005. Safe to re-run. Run the whole file once in the Supabase SQL Editor.
--
-- What it adds
--   * the new connection types, sync bookkeeping and the tables the new pages read
--     (orders and products, YouTube channel numbers, bank accounts and transactions)
--   * service-only functions the server uses to store connections and write synced data (svc_*, ingest_*)
--   * workspace-member functions the pages call (api_*), sample data for the demo workspace, and a better disconnect
-- Secrets (API keys, OAuth tokens) stay in integration_secrets, which browsers can never read.

-- ============================================================ connection bookkeeping
alter table public.connected_integrations drop constraint if exists connected_integrations_provider_check;
alter table public.connected_integrations add constraint connected_integrations_provider_check
  check (provider in ('stripe', 'shopify', 'github', 'youtube', 'barclays', 'vercel', 'render'));
alter table public.connected_integrations
  add column if not exists method     text,                                   -- how it was connected: key, oauth, app, token, openbanking
  add column if not exists settings   jsonb not null default '{}'::jsonb,     -- non-secret details (shop domain, channel, bank, ...)
  add column if not exists expires_at timestamptz;                            -- when the permission lapses (bank consent), if it does

alter table public.sync_runs drop constraint if exists sync_runs_kind_check;
alter table public.sync_runs add constraint sync_runs_kind_check check (kind in ('backfill', 'manual', 'scheduled', 'webhook', 'connect'));
alter table public.sync_runs drop constraint if exists sync_runs_status_check;
alter table public.sync_runs add constraint sync_runs_status_check check (status in ('running', 'succeeded', 'failed', 'partial'));

-- ============================================================ engineering additions
alter table public.repositories
  add column if not exists tracking_enabled boolean not null default true,
  add column if not exists is_private       boolean,
  add column if not exists pushed_at        timestamptz;

-- One row per commit on a default branch is stored as activity type 'commit'.
alter table public.repository_activity drop constraint if exists repository_activity_type_check;
alter table public.repository_activity add constraint repository_activity_type_check
  check (type in ('push', 'commit', 'pull_request_opened', 'pull_request_merged', 'release'));

-- 'deploy' = a release going out; 'build' = any other CI run (kept so build failures can be shown).
alter table public.deployments
  add column if not exists kind          text not null default 'deploy',
  add column if not exists workflow_name text;
alter table public.deployments drop constraint if exists deployments_kind_check;
alter table public.deployments add constraint deployments_kind_check check (kind in ('deploy', 'build'));
create index if not exists deployments_ws_kind_idx on public.deployments(workspace_id, kind, (coalesce(started_at, queued_at)) desc);

-- ============================================================ shop (orders, products)
create table if not exists public.commerce_products (
  id                 uuid primary key default gen_random_uuid(),
  workspace_id       uuid not null references public.workspaces(id) on delete cascade,
  integration_id     uuid references public.connected_integrations(id) on delete set null,
  source             text not null default 'shopify',
  external_id        text not null,
  title              text not null,
  status             text,
  vendor             text,
  product_type       text,
  total_inventory    integer,
  price_min_cents    bigint,
  price_max_cents    bigint,
  currency           char(3),
  created_at_source  timestamptz,
  updated_at_source  timestamptz,
  metadata           jsonb not null default '{}'::jsonb,
  created_at         timestamptz not null default now(),
  unique (workspace_id, source, external_id)
);
create index if not exists commerce_products_ws_idx on public.commerce_products(workspace_id);

create table if not exists public.commerce_orders (
  id                  uuid primary key default gen_random_uuid(),
  workspace_id        uuid not null references public.workspaces(id) on delete cascade,
  integration_id      uuid references public.connected_integrations(id) on delete set null,
  customer_id         uuid references public.customers(id) on delete set null,
  source              text not null default 'shopify',
  external_id         text not null,
  order_number        text,
  currency            char(3) not null,
  total_cents         bigint not null default 0,
  subtotal_cents      bigint not null default 0,
  tax_cents           bigint not null default 0,
  shipping_cents      bigint not null default 0,
  discount_cents      bigint not null default 0,
  refunded_cents      bigint not null default 0,
  item_count          integer not null default 0,        -- units across all lines
  financial_status    text,
  fulfillment_status  text,
  channel             text,
  is_cancelled        boolean not null default false,
  is_test             boolean not null default false,
  occurred_at         timestamptz not null,
  metadata            jsonb not null default '{}'::jsonb,
  created_at          timestamptz not null default now(),
  unique (workspace_id, source, external_id)
);
create index if not exists commerce_orders_ws_time_idx on public.commerce_orders(workspace_id, occurred_at desc);
create index if not exists commerce_orders_customer_idx on public.commerce_orders(customer_id);

create table if not exists public.commerce_order_items (
  id                   uuid primary key default gen_random_uuid(),
  workspace_id         uuid not null references public.workspaces(id) on delete cascade,
  order_id             uuid not null references public.commerce_orders(id) on delete cascade,
  product_id           uuid references public.commerce_products(id) on delete set null,
  external_id          text not null,
  product_external_id  text,
  title                text not null,
  variant_title        text,
  sku                  text,
  quantity             integer not null default 1,
  unit_price_cents     bigint not null default 0,
  total_cents          bigint not null default 0,          -- after discounts
  refunded_quantity    integer not null default 0,
  refunded_cents       bigint not null default 0,
  currency             char(3) not null,
  occurred_at          timestamptz not null,               -- the order's date, kept here so product reports need no join
  unique (order_id, external_id)
);
create index if not exists commerce_items_ws_time_idx on public.commerce_order_items(workspace_id, occurred_at desc);
create index if not exists commerce_items_product_idx on public.commerce_order_items(product_id);

-- ============================================================ channel (YouTube)
create table if not exists public.channels (
  id                 uuid primary key default gen_random_uuid(),
  workspace_id       uuid not null references public.workspaces(id) on delete cascade,
  integration_id     uuid references public.connected_integrations(id) on delete set null,
  platform           text not null default 'youtube',
  external_id        text not null,
  title              text,
  handle             text,
  thumbnail_url      text,
  subscriber_count   bigint,                 -- YouTube rounds this for large channels
  view_count         bigint,
  video_count        integer,
  subscribers_hidden boolean not null default false,
  revenue_enabled    boolean not null default false,
  currency           char(3) not null default 'usd',
  stats_at           timestamptz,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  unique (workspace_id, platform, external_id)
);
create table if not exists public.channel_daily (
  workspace_id   uuid not null references public.workspaces(id) on delete cascade,
  channel_id     uuid not null references public.channels(id) on delete cascade,
  day            date not null,
  views          bigint not null default 0,
  watch_minutes  bigint not null default 0,
  subs_gained    integer not null default 0,
  subs_lost      integer not null default 0,
  revenue_cents  bigint,                     -- null = not available for this channel
  primary key (channel_id, day)
);
create index if not exists channel_daily_ws_day_idx on public.channel_daily(workspace_id, day);

-- ============================================================ bank (Barclays through Open Banking)
create table if not exists public.bank_accounts (
  id              uuid primary key default gen_random_uuid(),
  workspace_id    uuid not null references public.workspaces(id) on delete cascade,
  integration_id  uuid references public.connected_integrations(id) on delete set null,
  external_id     text not null,
  institution     text,
  name            text,
  account_type    text,
  mask            text,                       -- last digits only, never the full number
  currency        char(3) not null,
  balance_cents   bigint,
  available_cents bigint,
  balance_type    text,
  balance_at      timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (workspace_id, external_id)
);
create table if not exists public.bank_transactions (
  id                  uuid primary key default gen_random_uuid(),
  workspace_id        uuid not null references public.workspaces(id) on delete cascade,
  account_id          uuid not null references public.bank_accounts(id) on delete cascade,
  external_id         text not null,
  amount_cents        bigint not null,        -- money out is negative
  currency            char(3) not null,
  booked_at           date not null,
  value_date          date,
  description         text,
  counterparty        text,
  reference           text,
  balance_after_cents bigint,
  created_at          timestamptz not null default now(),
  unique (account_id, external_id)
);
create index if not exists bank_tx_ws_date_idx on public.bank_transactions(workspace_id, booked_at desc);
create index if not exists bank_tx_account_idx on public.bank_transactions(account_id, booked_at desc);

-- ============================================================ row level security
alter table public.commerce_products    enable row level security;
alter table public.commerce_orders      enable row level security;
alter table public.commerce_order_items enable row level security;
alter table public.channels             enable row level security;
alter table public.channel_daily        enable row level security;
alter table public.bank_accounts        enable row level security;
alter table public.bank_transactions    enable row level security;

do $$
declare t text;
begin
  foreach t in array array['commerce_products', 'commerce_orders', 'commerce_order_items', 'channels', 'channel_daily'] loop
    execute format('drop policy if exists %I on public.%I', t || '_select', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.is_workspace_member(workspace_id))', t || '_select', t);
  end loop;
  -- Bank data is for owners and admins only.
  foreach t in array array['bank_accounts', 'bank_transactions'] loop
    execute format('drop policy if exists %I on public.%I', t || '_select', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.is_workspace_member(workspace_id, array[''owner'', ''admin'']))', t || '_select', t);
  end loop;
end $$;

grant select on public.commerce_products, public.commerce_orders, public.commerce_order_items, public.channels, public.channel_daily,
  public.bank_accounts, public.bank_transactions to authenticated;

-- ============================================================ service-only functions
-- The server calls these with the service-role key. Browsers can't: execute is revoked from everyone else at the end of this file.

create or replace function public.svc_authorize(p_user uuid, p_ws uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('role', m.role, 'is_demo', w.is_demo, 'name', w.name)
    from workspace_members m join workspaces w on w.id = m.workspace_id
   where m.workspace_id = p_ws and m.user_id = p_user $$;

-- Creates (or reconnects) a connection. A provider account can feed only one workspace at a time (see migration 0003).
create or replace function public.svc_upsert_integration(p_ws uuid, p_provider text, p_method text, p_external_id text,
  p_display text, p_settings jsonb, p_expires timestamptz) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r connected_integrations;
begin
  if nullif(p_external_id, '') is null then raise exception 'An account id is needed' using errcode = 'OR422'; end if;
  begin
    insert into connected_integrations(workspace_id, provider, method, external_account_id, display_name, settings, status, expires_at, last_error)
    values (p_ws, p_provider, p_method, p_external_id, p_display, coalesce(p_settings, '{}'::jsonb), 'connected', p_expires, null)
    on conflict (workspace_id, provider, external_account_id) do update set
      method = excluded.method, display_name = coalesce(excluded.display_name, connected_integrations.display_name),
      settings = connected_integrations.settings || excluded.settings, status = 'connected', expires_at = excluded.expires_at, last_error = null
    returning * into r;
  exception when unique_violation then
    raise exception 'account_in_use' using errcode = 'OR409';
  end;
  return to_jsonb(r);
end $$;

create or replace function public.svc_save_secrets(p_integration uuid, p_credentials text, p_webhook text default null) returns void
language sql security definer set search_path = public as $$
  insert into integration_secrets(integration_id, credentials_encrypted, webhook_secret_encrypted, updated_at)
  values (p_integration, p_credentials, p_webhook, now())
  on conflict (integration_id) do update set credentials_encrypted = excluded.credentials_encrypted,
    webhook_secret_encrypted = coalesce(excluded.webhook_secret_encrypted, integration_secrets.webhook_secret_encrypted), updated_at = now() $$;

create or replace function public.svc_get_integration(p_integration uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('integration', to_jsonb(i), 'credentials', s.credentials_encrypted, 'webhook_secret', s.webhook_secret_encrypted)
    from connected_integrations i left join integration_secrets s on s.integration_id = i.id where i.id = p_integration $$;

-- Changes only the fields named in the patch.
create or replace function public.svc_set_integration(p_integration uuid, p_patch jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r connected_integrations;
begin
  begin
    update connected_integrations set
      status              = case when p_patch ? 'status' then p_patch->>'status' else status end,
      last_error          = case when p_patch ? 'last_error' then nullif(p_patch->>'last_error', '') else last_error end,
      last_synced_at      = case when p_patch ? 'last_synced_at' then (p_patch->>'last_synced_at')::timestamptz else last_synced_at end,
      display_name        = case when p_patch ? 'display_name' then p_patch->>'display_name' else display_name end,
      settings            = case when p_patch ? 'settings' then settings || (p_patch->'settings') else settings end,
      sync_cursor         = case when p_patch ? 'sync_cursor' then coalesce(p_patch->'sync_cursor', '{}'::jsonb) else sync_cursor end,
      expires_at          = case when p_patch ? 'expires_at' then (p_patch->>'expires_at')::timestamptz else expires_at end,
      external_account_id = case when p_patch ? 'external_account_id' then p_patch->>'external_account_id' else external_account_id end
    where id = p_integration returning * into r;
  exception when unique_violation then
    raise exception 'account_in_use' using errcode = 'OR409';
  end;
  if r.id is null then raise exception 'Integration not found' using errcode = 'OR404'; end if;
  return to_jsonb(r);
end $$;

-- One sync at a time per connection. A run that has been "running" for too long is written off so it can't block forever.
create or replace function public.svc_start_sync(p_integration uuid, p_kind text, p_stale_seconds int default 600) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_ws uuid; v_run uuid;
begin
  select workspace_id into v_ws from connected_integrations where id = p_integration;
  if v_ws is null then raise exception 'Integration not found' using errcode = 'OR404'; end if;
  update sync_runs set status = 'failed', finished_at = now(), error = 'The sync did not finish (it timed out).'
   where integration_id = p_integration and status = 'running' and started_at < now() - make_interval(secs => p_stale_seconds);
  begin
    insert into sync_runs(workspace_id, integration_id, kind) values (v_ws, p_integration, p_kind) returning id into v_run;
  exception when unique_violation then
    return jsonb_build_object('started', false, 'reason', 'already_running');
  end;
  return jsonb_build_object('started', true, 'run_id', v_run);
end $$;

create or replace function public.svc_finish_sync(p_run uuid, p_status text, p_stats jsonb, p_error text) returns void
language sql security definer set search_path = public as $$
  update sync_runs set status = p_status, finished_at = now(), stats = coalesce(p_stats, '{}'::jsonb), error = p_error where id = p_run $$;

-- Connected integrations that are due: never synced, older than p_stale_seconds, or a backfill that stopped part-way.
create or replace function public.svc_due_integrations(p_limit int default 20, p_stale_seconds int default 3600) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', q.id, 'workspace_id', q.workspace_id, 'provider', q.provider, 'last_synced_at', q.last_synced_at) order by q.last_synced_at nulls first), '[]'::jsonb)
    from (select i.id, i.workspace_id, i.provider, i.last_synced_at from connected_integrations i
           where i.status = 'connected'
             and not exists (select 1 from sync_runs r where r.integration_id = i.id and r.status = 'running' and r.started_at > now() - interval '10 minutes')
             and (i.last_synced_at is null or i.last_synced_at < now() - make_interval(secs => p_stale_seconds) or coalesce(i.sync_cursor->>'done', 'true') = 'false')
           order by i.last_synced_at nulls first limit greatest(p_limit, 1)) q $$;

-- The live connections of one workspace (used to refresh them when someone opens the app).
create or replace function public.svc_workspace_integrations(p_ws uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'provider', i.provider, 'last_synced_at', i.last_synced_at,
           'needs_continue', coalesce(i.sync_cursor->>'done', 'true') = 'false') order by i.created_at), '[]'::jsonb)
    from connected_integrations i where i.workspace_id = p_ws and i.status = 'connected' $$;

-- Which of these provider customer ids Bloom hasn't stored yet (so the server can fetch just those).
create or replace function public.svc_missing_customers(p_ws uuid, p_source text, p_ids text[]) returns text[]
language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(i), '{}') from (select distinct i from unnest(coalesce(p_ids, '{}')) i where i is not null and i <> '') q
   where not exists (select 1 from customers c where c.workspace_id = p_ws and c.source = p_source and c.external_id = q.i) $$;

-- The repositories a GitHub connection knows about and whether the user has switched tracking off for them.
create or replace function public.svc_repositories(p_integration uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('external_id', external_id, 'full_name', full_name, 'tracking_enabled', tracking_enabled, 'pushed_at', pushed_at)), '[]'::jsonb)
    from repositories where integration_id = p_integration $$;

create or replace function public.svc_find_integration(p_provider text, p_external_id text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('id', id, 'workspace_id', workspace_id, 'provider', provider, 'status', status)
    from connected_integrations where provider = p_provider and external_account_id = p_external_id and status = 'connected' limit 1 $$;

-- True the first time a delivery id is seen; false for repeats (providers retry).
create or replace function public.svc_record_webhook(p_provider text, p_event_id text, p_event_type text, p_ws uuid default null) returns boolean
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  insert into webhook_events(workspace_id, provider, event_id, event_type, payload, status, processed_at)
  values (p_ws, p_provider, p_event_id, p_event_type, '{}'::jsonb, 'processed', now())
  on conflict (provider, event_id) do nothing;
  get diagnostics n = row_count;
  if random() < 0.02 then delete from webhook_events where received_at < now() - interval '30 days'; end if;
  return n > 0;
end $$;

-- Disconnect: stop syncing and forget the credentials; optionally remove what this connection brought in.
create or replace function public.svc_disconnect(p_ws uuid, p_id uuid, p_delete_data boolean default false) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform 1 from connected_integrations where id = p_id and workspace_id = p_ws;
  if not found then raise exception 'Integration not found' using errcode = 'OR404'; end if;
  update connected_integrations set status = 'disconnected', last_error = null, expires_at = null where id = p_id;
  delete from integration_secrets where integration_id = p_id;
  if p_delete_data then
    delete from revenue_transactions  where workspace_id = p_ws and integration_id = p_id;
    delete from revenue_subscriptions where workspace_id = p_ws and integration_id = p_id;
    delete from commerce_orders       where workspace_id = p_ws and integration_id = p_id;   -- lines go with them
    delete from commerce_products     where workspace_id = p_ws and integration_id = p_id;
    delete from customers             where workspace_id = p_ws and integration_id = p_id;   -- their activity goes with them
    delete from channels              where workspace_id = p_ws and integration_id = p_id;   -- daily numbers go with them
    delete from bank_accounts         where workspace_id = p_ws and integration_id = p_id;   -- transactions go with them
    delete from deployments           where workspace_id = p_ws and repository_id in (select id from repositories where workspace_id = p_ws and integration_id = p_id);
    delete from repositories          where workspace_id = p_ws and integration_id = p_id;   -- activity goes with them
    update connected_integrations set sync_cursor = '{}'::jsonb, last_synced_at = null where id = p_id;   -- a later reconnect imports everything again
  end if;
end $$;

-- ============================================================ writing synced data (idempotent upserts, batch at a time)

-- Customers, subscriptions, payments/refunds and customer activity, for Stripe or Shopify.
create or replace function public.ingest_revenue(p_ws uuid, p_integration uuid, p_source text, p_data jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare n_c int := 0; n_s int := 0; n_t int := 0; n_a int := 0; v_ids uuid[]; v uuid;
begin
  if p_source not in ('stripe', 'shopify') then raise exception 'Unsupported source' using errcode = 'OR422'; end if;

  with src as (
    select distinct on (x->>'external_id') x from jsonb_array_elements(coalesce(p_data->'customers', '[]'::jsonb)) x
     where nullif(x->>'external_id', '') is not null order by x->>'external_id'),
  up as (
    insert into customers(workspace_id, integration_id, source, external_id, name, email, created_at, metadata)
    select p_ws, p_integration, p_source, x->>'external_id', nullif(x->>'name', ''), nullif(x->>'email', ''),
           coalesce((x->>'created_at')::timestamptz, now()), coalesce(x->'metadata', '{}'::jsonb) from src
    on conflict (workspace_id, source, external_id) do update set
      integration_id = excluded.integration_id, name = coalesce(excluded.name, customers.name),
      email = coalesce(excluded.email, customers.email), metadata = customers.metadata || excluded.metadata
    returning 1)
  select count(*) into n_c from up;

  with src as (
    select distinct on (x->>'external_id') x from jsonb_array_elements(coalesce(p_data->'subscriptions', '[]'::jsonb)) x
     where nullif(x->>'external_id', '') is not null order by x->>'external_id'),
  up as (
    insert into revenue_subscriptions(workspace_id, integration_id, customer_id, source, external_id, status, plan_name, billing_interval, interval_count,
        unit_amount_cents, quantity, currency, current_period_start, current_period_end, started_at, canceled_at, metadata)
    select p_ws, p_integration, c.id, p_source, x->>'external_id', x->>'status', nullif(x->>'plan_name', ''), x->>'billing_interval',
           coalesce((x->>'interval_count')::int, 1), coalesce((x->>'unit_amount_cents')::bigint, 0), coalesce((x->>'quantity')::int, 1),
           lower(x->>'currency'), (x->>'current_period_start')::timestamptz, (x->>'current_period_end')::timestamptz,
           (x->>'started_at')::timestamptz, (x->>'canceled_at')::timestamptz, coalesce(x->'metadata', '{}'::jsonb)
      from src left join customers c on c.workspace_id = p_ws and c.source = p_source and c.external_id = x->>'customer_external_id'
    on conflict (workspace_id, source, external_id) do update set
      integration_id = excluded.integration_id, customer_id = coalesce(excluded.customer_id, revenue_subscriptions.customer_id),
      status = excluded.status, plan_name = excluded.plan_name, billing_interval = excluded.billing_interval, interval_count = excluded.interval_count,
      unit_amount_cents = excluded.unit_amount_cents, quantity = excluded.quantity, currency = excluded.currency,
      current_period_start = excluded.current_period_start, current_period_end = excluded.current_period_end,
      started_at = coalesce(excluded.started_at, revenue_subscriptions.started_at), canceled_at = excluded.canceled_at,
      metadata = revenue_subscriptions.metadata || excluded.metadata
    returning 1)
  select count(*) into n_s from up;

  with src as (
    select distinct on (x->>'external_id') x from jsonb_array_elements(coalesce(p_data->'transactions', '[]'::jsonb)) x
     where nullif(x->>'external_id', '') is not null order by x->>'external_id'),
  up as (
    insert into revenue_transactions(workspace_id, integration_id, customer_id, subscription_id, source, external_id, type, status, amount_cents,
        currency, product_name, description, occurred_at, metadata)
    select p_ws, p_integration, c.id, s.id, p_source, x->>'external_id', x->>'type', x->>'status', (x->>'amount_cents')::bigint,
           lower(x->>'currency'), nullif(x->>'product_name', ''), nullif(x->>'description', ''), (x->>'occurred_at')::timestamptz,
           coalesce(x->'metadata', '{}'::jsonb)
      from src
      left join customers c on c.workspace_id = p_ws and c.source = p_source and c.external_id = x->>'customer_external_id'
      left join revenue_subscriptions s on s.workspace_id = p_ws and s.source = p_source and s.external_id = x->>'subscription_external_id'
    on conflict (workspace_id, source, external_id) do update set
      integration_id = excluded.integration_id, customer_id = coalesce(excluded.customer_id, revenue_transactions.customer_id),
      subscription_id = coalesce(excluded.subscription_id, revenue_transactions.subscription_id), status = excluded.status,
      amount_cents = excluded.amount_cents, product_name = coalesce(excluded.product_name, revenue_transactions.product_name),
      description = coalesce(excluded.description, revenue_transactions.description), metadata = revenue_transactions.metadata || excluded.metadata
    returning 1)
  select count(*) into n_t from up;

  with src as (
    select x from jsonb_array_elements(coalesce(p_data->'activity', '[]'::jsonb)) x where nullif(x->>'external_id', '') is not null),
  up as (
    insert into customer_activity(workspace_id, customer_id, type, description, external_id, occurred_at, metadata)
    select distinct on (c.id, x->>'type', x->>'external_id') p_ws, c.id, x->>'type', x->>'description', x->>'external_id',
           (x->>'occurred_at')::timestamptz, coalesce(x->'metadata', '{}'::jsonb)
      from src join customers c on c.workspace_id = p_ws and c.source = p_source and c.external_id = x->>'customer_external_id'
    on conflict (workspace_id, customer_id, type, external_id) where external_id is not null do nothing
    returning 1)
  select count(*) into n_a from up;

  select coalesce(array_agg(distinct c.id), '{}') into v_ids from customers c
   where c.workspace_id = p_ws and c.source = p_source and c.external_id in (
     select e from (
       select x->>'external_id' as e from jsonb_array_elements(coalesce(p_data->'customers', '[]'::jsonb)) x
       union select x->>'customer_external_id' from jsonb_array_elements(coalesce(p_data->'subscriptions', '[]'::jsonb)) x
       union select x->>'customer_external_id' from jsonb_array_elements(coalesce(p_data->'transactions', '[]'::jsonb)) x
       union select x->>'customer_external_id' from jsonb_array_elements(coalesce(p_data->'activity', '[]'::jsonb)) x) q where e is not null);
  foreach v in array v_ids loop perform public.refresh_customer_rollup(p_ws, v); end loop;

  return jsonb_build_object('customers', n_c, 'subscriptions', n_s, 'transactions', n_t, 'activity', n_a);
end $$;

-- Shop products, orders and their lines.
create or replace function public.ingest_commerce(p_ws uuid, p_integration uuid, p_source text, p_data jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare n_p int := 0; n_o int := 0; n_i int := 0;
begin
  if p_source not in ('shopify') then raise exception 'Unsupported source' using errcode = 'OR422'; end if;

  with src as (
    select distinct on (x->>'external_id') x from jsonb_array_elements(coalesce(p_data->'products', '[]'::jsonb)) x
     where nullif(x->>'external_id', '') is not null order by x->>'external_id'),
  up as (
    insert into commerce_products(workspace_id, integration_id, source, external_id, title, status, vendor, product_type, total_inventory,
        price_min_cents, price_max_cents, currency, created_at_source, updated_at_source, metadata)
    select p_ws, p_integration, p_source, x->>'external_id', coalesce(nullif(x->>'title', ''), 'Untitled product'), x->>'status', x->>'vendor',
           x->>'product_type', (x->>'total_inventory')::int, (x->>'price_min_cents')::bigint, (x->>'price_max_cents')::bigint,
           lower(x->>'currency'), (x->>'created_at')::timestamptz, (x->>'updated_at')::timestamptz, coalesce(x->'metadata', '{}'::jsonb) from src
    on conflict (workspace_id, source, external_id) do update set
      integration_id = excluded.integration_id, title = excluded.title, status = excluded.status, vendor = excluded.vendor,
      product_type = excluded.product_type, total_inventory = excluded.total_inventory, price_min_cents = excluded.price_min_cents,
      price_max_cents = excluded.price_max_cents, currency = excluded.currency, updated_at_source = excluded.updated_at_source,
      metadata = commerce_products.metadata || excluded.metadata
    returning 1)
  select count(*) into n_p from up;

  with src as (
    select distinct on (x->>'external_id') x from jsonb_array_elements(coalesce(p_data->'orders', '[]'::jsonb)) x
     where nullif(x->>'external_id', '') is not null order by x->>'external_id'),
  up as (
    insert into commerce_orders(workspace_id, integration_id, customer_id, source, external_id, order_number, currency, total_cents, subtotal_cents,
        tax_cents, shipping_cents, discount_cents, refunded_cents, item_count, financial_status, fulfillment_status, channel, is_cancelled, is_test,
        occurred_at, metadata)
    select p_ws, p_integration, c.id, p_source, x->>'external_id', x->>'order_number', lower(x->>'currency'),
           coalesce((x->>'total_cents')::bigint, 0), coalesce((x->>'subtotal_cents')::bigint, 0), coalesce((x->>'tax_cents')::bigint, 0),
           coalesce((x->>'shipping_cents')::bigint, 0), coalesce((x->>'discount_cents')::bigint, 0), coalesce((x->>'refunded_cents')::bigint, 0),
           coalesce((x->>'item_count')::int, 0), x->>'financial_status', x->>'fulfillment_status', x->>'channel',
           coalesce((x->>'is_cancelled')::boolean, false), coalesce((x->>'is_test')::boolean, false),
           (x->>'occurred_at')::timestamptz, coalesce(x->'metadata', '{}'::jsonb)
      from src left join customers c on c.workspace_id = p_ws and c.source = p_source and c.external_id = x->>'customer_external_id'
    on conflict (workspace_id, source, external_id) do update set
      integration_id = excluded.integration_id, customer_id = coalesce(excluded.customer_id, commerce_orders.customer_id),
      order_number = excluded.order_number, currency = excluded.currency, total_cents = excluded.total_cents, subtotal_cents = excluded.subtotal_cents,
      tax_cents = excluded.tax_cents, shipping_cents = excluded.shipping_cents, discount_cents = excluded.discount_cents,
      refunded_cents = excluded.refunded_cents, item_count = excluded.item_count, financial_status = excluded.financial_status,
      fulfillment_status = excluded.fulfillment_status, channel = excluded.channel, is_cancelled = excluded.is_cancelled,
      is_test = excluded.is_test, occurred_at = excluded.occurred_at, metadata = commerce_orders.metadata || excluded.metadata
    returning 1)
  select count(*) into n_o from up;

  -- Lines are replaced with what the shop says now (an order can be edited or part-refunded after it was placed).
  delete from commerce_order_items i using commerce_orders o
   where i.order_id = o.id and o.workspace_id = p_ws and o.source = p_source
     and o.external_id in (select x->>'external_id' from jsonb_array_elements(coalesce(p_data->'orders', '[]'::jsonb)) x);
  with ord as (
    select distinct on (x->>'external_id') x from jsonb_array_elements(coalesce(p_data->'orders', '[]'::jsonb)) x
     where nullif(x->>'external_id', '') is not null order by x->>'external_id'),
  up as (
    insert into commerce_order_items(workspace_id, order_id, product_id, external_id, product_external_id, title, variant_title, sku, quantity,
        unit_price_cents, total_cents, refunded_quantity, refunded_cents, currency, occurred_at)
    select p_ws, o.id, p.id, i->>'external_id', i->>'product_external_id', coalesce(nullif(i->>'title', ''), 'Item'), i->>'variant_title', i->>'sku',
           coalesce((i->>'quantity')::int, 1), coalesce((i->>'unit_price_cents')::bigint, 0), coalesce((i->>'total_cents')::bigint, 0),
           coalesce((i->>'refunded_quantity')::int, 0), coalesce((i->>'refunded_cents')::bigint, 0), o.currency, o.occurred_at
      from ord
      cross join lateral jsonb_array_elements(coalesce(ord.x->'items', '[]'::jsonb)) i
      join commerce_orders o on o.workspace_id = p_ws and o.source = p_source and o.external_id = ord.x->>'external_id'
      left join commerce_products p on p.workspace_id = p_ws and p.source = p_source and p.external_id = i->>'product_external_id'
    on conflict (order_id, external_id) do nothing
    returning 1)
  select count(*) into n_i from up;

  return jsonb_build_object('products', n_p, 'orders', n_o, 'items', n_i);
end $$;

-- GitHub: repositories, deployments / CI runs, and commits, pull requests and releases.
create or replace function public.ingest_engineering(p_ws uuid, p_integration uuid, p_data jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare n_r int := 0; n_d int := 0; n_a int := 0;
begin
  with src as (
    select distinct on (x->>'external_id') x from jsonb_array_elements(coalesce(p_data->'repositories', '[]'::jsonb)) x
     where nullif(x->>'external_id', '') is not null order by x->>'external_id'),
  up as (
    insert into repositories(workspace_id, integration_id, provider, external_id, full_name, default_branch, html_url, is_archived, is_private, pushed_at, tracking_enabled)
    select p_ws, p_integration, 'github', x->>'external_id', x->>'full_name', x->>'default_branch', x->>'html_url',
           coalesce((x->>'is_archived')::boolean, false), (x->>'is_private')::boolean, (x->>'pushed_at')::timestamptz, coalesce((x->>'tracking_enabled')::boolean, true) from src
    on conflict (workspace_id, provider, external_id) do update set
      integration_id = excluded.integration_id, full_name = excluded.full_name, default_branch = excluded.default_branch,
      html_url = excluded.html_url, is_archived = excluded.is_archived, is_private = excluded.is_private, pushed_at = excluded.pushed_at
    returning 1)
  select count(*) into n_r from up;

  with src as (
    select distinct on (coalesce(x->>'provider', 'github_actions'), x->>'external_id') x from jsonb_array_elements(coalesce(p_data->'deployments', '[]'::jsonb)) x
     where nullif(x->>'external_id', '') is not null order by coalesce(x->>'provider', 'github_actions'), x->>'external_id'),
  up as (
    insert into deployments(workspace_id, repository_id, provider, external_id, kind, environment, workflow_name, branch, commit_sha, commit_message,
        triggered_by, status, queued_at, started_at, completed_at, failure_message, run_url)
    select p_ws, r.id, coalesce(x->>'provider', 'github_actions'), x->>'external_id', coalesce(x->>'kind', 'deploy'), x->>'environment', x->>'workflow_name',
           x->>'branch', x->>'commit_sha', left(x->>'commit_message', 300), x->>'triggered_by', x->>'status', (x->>'queued_at')::timestamptz,
           (x->>'started_at')::timestamptz, (x->>'completed_at')::timestamptz, left(x->>'failure_message', 500), x->>'run_url'
      from src left join repositories r on r.workspace_id = p_ws and r.provider = 'github' and r.external_id = x->>'repo_external_id'
    on conflict (workspace_id, provider, external_id) do update set
      repository_id = coalesce(excluded.repository_id, deployments.repository_id), kind = excluded.kind, environment = excluded.environment,
      workflow_name = excluded.workflow_name, branch = excluded.branch, commit_sha = excluded.commit_sha, commit_message = excluded.commit_message,
      triggered_by = excluded.triggered_by, status = excluded.status, queued_at = coalesce(excluded.queued_at, deployments.queued_at),
      started_at = coalesce(excluded.started_at, deployments.started_at), completed_at = excluded.completed_at,
      failure_message = excluded.failure_message, run_url = excluded.run_url
    returning 1)
  select count(*) into n_d from up;

  with src as (
    select x from jsonb_array_elements(coalesce(p_data->'activity', '[]'::jsonb)) x where nullif(x->>'external_id', '') is not null),
  up as (
    insert into repository_activity(workspace_id, repository_id, type, actor, ref, external_id, occurred_at, metadata)
    select distinct on (r.id, x->>'type', x->>'external_id') p_ws, r.id, x->>'type', x->>'actor', x->>'ref', x->>'external_id',
           (x->>'occurred_at')::timestamptz, coalesce(x->'metadata', '{}'::jsonb)
      from src join repositories r on r.workspace_id = p_ws and r.provider = 'github' and r.external_id = x->>'repo_external_id'
    on conflict (workspace_id, repository_id, type, external_id) where external_id is not null do nothing
    returning 1)
  select count(*) into n_a from up;

  return jsonb_build_object('repositories', n_r, 'deployments', n_d, 'activity', n_a);
end $$;

-- YouTube: the channel and its day-by-day numbers.
create or replace function public.ingest_channel(p_ws uuid, p_integration uuid, p_data jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare c jsonb := p_data->'channel'; v_id uuid; n_d int := 0;
begin
  if c is null or nullif(c->>'external_id', '') is null then raise exception 'A channel is needed' using errcode = 'OR422'; end if;
  insert into channels(workspace_id, integration_id, platform, external_id, title, handle, thumbnail_url, subscriber_count, view_count, video_count,
      subscribers_hidden, revenue_enabled, currency, stats_at)
  values (p_ws, p_integration, 'youtube', c->>'external_id', c->>'title', c->>'handle', c->>'thumbnail_url', (c->>'subscriber_count')::bigint,
          (c->>'view_count')::bigint, (c->>'video_count')::int, coalesce((c->>'subscribers_hidden')::boolean, false),
          coalesce((c->>'revenue_enabled')::boolean, false), lower(coalesce(c->>'currency', 'usd')), now())
  on conflict (workspace_id, platform, external_id) do update set
    integration_id = excluded.integration_id, title = excluded.title, handle = excluded.handle, thumbnail_url = excluded.thumbnail_url,
    subscriber_count = excluded.subscriber_count, view_count = excluded.view_count, video_count = excluded.video_count,
    subscribers_hidden = excluded.subscribers_hidden, revenue_enabled = excluded.revenue_enabled, currency = excluded.currency,
    stats_at = now(), updated_at = now()
  returning id into v_id;

  with src as (
    select distinct on (x->>'day') x from jsonb_array_elements(coalesce(p_data->'days', '[]'::jsonb)) x where nullif(x->>'day', '') is not null order by x->>'day'),
  up as (
    insert into channel_daily(workspace_id, channel_id, day, views, watch_minutes, subs_gained, subs_lost, revenue_cents)
    select p_ws, v_id, (x->>'day')::date, coalesce((x->>'views')::bigint, 0), coalesce((x->>'watch_minutes')::bigint, 0),
           coalesce((x->>'subs_gained')::int, 0), coalesce((x->>'subs_lost')::int, 0), (x->>'revenue_cents')::bigint from src
    on conflict (channel_id, day) do update set views = excluded.views, watch_minutes = excluded.watch_minutes, subs_gained = excluded.subs_gained,
      subs_lost = excluded.subs_lost, revenue_cents = excluded.revenue_cents
    returning 1)
  select count(*) into n_d from up;
  return jsonb_build_object('channel', v_id, 'days', n_d);
end $$;

-- Bank: accounts (with their latest balance) and booked transactions. Balance history is rebuilt from the transactions when shown.
create or replace function public.ingest_bank(p_ws uuid, p_integration uuid, p_data jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare n_a int := 0; n_t int := 0;
begin
  with src as (
    select distinct on (x->>'external_id') x from jsonb_array_elements(coalesce(p_data->'accounts', '[]'::jsonb)) x
     where nullif(x->>'external_id', '') is not null order by x->>'external_id'),
  up as (
    insert into bank_accounts(workspace_id, integration_id, external_id, institution, name, account_type, mask, currency, balance_cents,
        available_cents, balance_type, balance_at)
    select p_ws, p_integration, x->>'external_id', x->>'institution', x->>'name', x->>'account_type', x->>'mask', lower(coalesce(x->>'currency', 'gbp')),
           (x->>'balance_cents')::bigint, (x->>'available_cents')::bigint, x->>'balance_type', (x->>'balance_at')::timestamptz from src
    on conflict (workspace_id, external_id) do update set
      integration_id = excluded.integration_id, institution = coalesce(excluded.institution, bank_accounts.institution),
      name = coalesce(excluded.name, bank_accounts.name), account_type = coalesce(excluded.account_type, bank_accounts.account_type),
      mask = coalesce(excluded.mask, bank_accounts.mask), currency = excluded.currency,
      balance_cents = coalesce(excluded.balance_cents, bank_accounts.balance_cents),
      available_cents = coalesce(excluded.available_cents, bank_accounts.available_cents),
      balance_type = coalesce(excluded.balance_type, bank_accounts.balance_type),
      balance_at = coalesce(excluded.balance_at, bank_accounts.balance_at), updated_at = now()
    returning 1)
  select count(*) into n_a from up;

  with src as (
    select distinct on (a.id, x->>'external_id') a.id as account_id, x
      from jsonb_array_elements(coalesce(p_data->'transactions', '[]'::jsonb)) x
      join bank_accounts a on a.workspace_id = p_ws and a.external_id = x->>'account_external_id'
     where nullif(x->>'external_id', '') is not null order by a.id, x->>'external_id'),
  up as (
    insert into bank_transactions(workspace_id, account_id, external_id, amount_cents, currency, booked_at, value_date, description, counterparty,
        reference, balance_after_cents)
    select p_ws, account_id, x->>'external_id', (x->>'amount_cents')::bigint, lower(x->>'currency'), (x->>'booked_at')::date, (x->>'value_date')::date,
           left(x->>'description', 400), left(x->>'counterparty', 200), left(x->>'reference', 200), (x->>'balance_after_cents')::bigint from src
    on conflict (account_id, external_id) do update set
      amount_cents = excluded.amount_cents, booked_at = excluded.booked_at, value_date = excluded.value_date, description = excluded.description,
      counterparty = excluded.counterparty, reference = excluded.reference, balance_after_cents = excluded.balance_after_cents
    returning 1)
  select count(*) into n_t from up;

  return jsonb_build_object('accounts', n_a, 'transactions', n_t);
end $$;

-- ============================================================ what the pages call (signed-in members only; see the grants at the end)

-- Revenue now comes from Stripe and Shopify, so "is anything connected?" looks at both.
create or replace function public.orbit_data_status(p_ws uuid) returns jsonb
language sql stable as $$
  select jsonb_build_object(
    'stripe_connected', exists(select 1 from public.connected_integrations where workspace_id = p_ws and provider = 'stripe' and status = 'connected'),
    'revenue_connected', exists(select 1 from public.connected_integrations where workspace_id = p_ws and provider in ('stripe', 'shopify') and status = 'connected'),
    'has_transactions', exists(select 1 from public.revenue_transactions where workspace_id = p_ws),
    'sources', (select coalesce(jsonb_agg(distinct provider order by provider), '[]'::jsonb) from public.connected_integrations
                 where workspace_id = p_ws and provider in ('stripe', 'shopify') and status = 'connected'),
    'last_synced_at', (select max(last_synced_at) from public.connected_integrations where workspace_id = p_ws and provider in ('stripe', 'shopify') and status = 'connected')) $$;

-- Where one provider stands for a workspace: connected, needs attention, last sync, still catching up.
create or replace function public.orbit_provider_status(p_ws uuid, p_provider text) returns jsonb
language sql stable as $$
  select jsonb_build_object(
    'connected', coalesce(count(*) filter (where status = 'connected') > 0, false),
    'error', coalesce(count(*) filter (where status = 'error') > 0, false),
    'last_synced_at', max(last_synced_at) filter (where status in ('connected', 'error')),
    'last_error', (array_agg(last_error order by updated_at desc) filter (where status = 'error' and last_error is not null))[1],
    'needs_continue', coalesce(bool_or(coalesce(sync_cursor->>'done', 'true') = 'false') filter (where status = 'connected'), false),
    'expires_at', min(expires_at) filter (where status in ('connected', 'error')))
  from public.connected_integrations where workspace_id = p_ws and provider = p_provider and status <> 'disconnected' $$;

-- ============================================================ integrations
create or replace function public.api_integrations(p_ws uuid) returns jsonb
language plpgsql stable as $$
declare v_out jsonb;
begin
  perform public.orbit_require(p_ws);
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', i.id, 'provider', i.provider, 'status', i.status, 'method', i.method, 'display_name', i.display_name,
      'external_account_id', i.external_account_id, 'last_synced_at', i.last_synced_at, 'last_error', i.last_error,
      'expires_at', i.expires_at, 'created_at', i.created_at, 'settings', i.settings,
      'needs_continue', coalesce(i.sync_cursor->>'done', 'true') = 'false',
      'progress', i.sync_cursor->'progress',
      'syncing', exists(select 1 from public.sync_runs r where r.integration_id = i.id and r.status = 'running' and r.started_at > now() - interval '10 minutes'),
      'last_run', (select jsonb_build_object('status', r.status, 'kind', r.kind, 'started_at', r.started_at, 'finished_at', r.finished_at, 'stats', r.stats, 'error', r.error)
                     from public.sync_runs r where r.integration_id = i.id and r.status <> 'running' order by r.started_at desc limit 1)
    ) order by i.created_at), '[]'::jsonb)
    into v_out from public.connected_integrations i where i.workspace_id = p_ws and i.status <> 'disconnected';
  return v_out;
end $$;

-- Browsers call this only if the BLOOM server is unreachable; the server's own disconnect also revokes the provider's access.
create or replace function public.api_disconnect_integration(p_ws uuid, p_id uuid, p_delete_data boolean default false) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.orbit_require(p_ws, array['owner', 'admin']);
  perform public.svc_disconnect(p_ws, p_id, coalesce(p_delete_data, false));
end $$;

-- ============================================================ store (Shopify): orders, customers, products, sales
create or replace function public.orbit_store_currency(p_ws uuid, p_req text) returns text
language plpgsql stable as $$
declare v text;
begin
  if nullif(p_req, '') is not null then return lower(p_req); end if;
  select currency::text into v from public.commerce_orders
   where workspace_id = p_ws and not is_test and not is_cancelled group by currency order by sum(total_cents) desc, currency limit 1;
  return coalesce(v, public.orbit_resolve_currency(p_ws, null));
end $$;

-- Cancelled and test orders are left out of every figure (cancelled ones are counted on their own).
-- A buyer is a Shopify customer, or, for guest checkouts, the email address on the order.
create or replace function public.orbit_store_totals(p_ws uuid, p_cur text, p_s date, p_e date) returns jsonb
language plpgsql stable as $$
declare lo timestamptz := public.orbit_ts(p_s); hi timestamptz := public.orbit_ts(p_e + 1); r record; v_new bigint; v_cancelled bigint;
begin
  select count(*) as orders, coalesce(sum(item_count), 0)::bigint as units, coalesce(sum(total_cents), 0)::bigint as gross,
         coalesce(sum(refunded_cents), 0)::bigint as refunds, coalesce(sum(tax_cents), 0)::bigint as taxes,
         coalesce(sum(shipping_cents), 0)::bigint as shipping, coalesce(sum(discount_cents), 0)::bigint as discounts,
         count(*) filter (where refunded_cents > 0) as refunded_orders,
         count(distinct coalesce(customer_id::text, nullif(lower(metadata->>'customer_email'), ''))) as customers
    into r from public.commerce_orders
   where workspace_id = p_ws and currency = p_cur and not is_test and not is_cancelled and occurred_at >= lo and occurred_at < hi;
  select count(*) into v_new from (
    select x.bk from (
      select coalesce(o.customer_id::text, nullif(lower(o.metadata->>'customer_email'), '')) as bk, o.occurred_at
        from public.commerce_orders o where o.workspace_id = p_ws and not o.is_test and not o.is_cancelled) x
     where x.bk is not null and x.bk in (
       select coalesce(y.customer_id::text, nullif(lower(y.metadata->>'customer_email'), '')) from public.commerce_orders y
        where y.workspace_id = p_ws and y.currency = p_cur and not y.is_test and not y.is_cancelled and y.occurred_at >= lo and y.occurred_at < hi)
     group by x.bk having min(x.occurred_at) >= lo) q;
  select count(*) into v_cancelled from public.commerce_orders
   where workspace_id = p_ws and currency = p_cur and not is_test and is_cancelled and occurred_at >= lo and occurred_at < hi;
  return jsonb_build_object('orders', r.orders, 'units', r.units, 'gross_sales', r.gross, 'refunds', r.refunds, 'net_sales', r.gross - r.refunds,
    'taxes', r.taxes, 'shipping', r.shipping, 'discounts', r.discounts, 'refunded_orders', r.refunded_orders, 'cancelled_orders', v_cancelled,
    'avg_order_value', case when r.orders > 0 then round(r.gross::numeric / r.orders) end,
    'customers', r.customers, 'new_customers', v_new, 'returning_customers', r.customers - v_new);
end $$;

create or replace function public.api_store_summary(p_ws uuid, p_from date default null, p_to date default null,
  p_compare text default 'previous_period', p_currency text default null) returns jsonb
language plpgsql stable as $$
declare v_demo boolean := public.orbit_require(p_ws); v_s date; v_e date; v_ps date; v_pe date; v_cur text;
  v_now jsonb; v_prev jsonb; v_change jsonb; v_cmp jsonb; k text;
begin
  select s, e into v_s, v_e from public.orbit_range(p_from, p_to);
  select ps, pe into v_ps, v_pe from public.orbit_comparison(v_s, v_e, coalesce(p_compare, 'previous_period'));
  v_cur := public.orbit_store_currency(p_ws, p_currency);
  v_now := public.orbit_store_totals(p_ws, v_cur, v_s, v_e);
  if v_ps is not null then
    v_prev := public.orbit_store_totals(p_ws, v_cur, v_ps, v_pe);
    v_cmp := jsonb_build_object('kind', coalesce(p_compare, 'previous_period'), 'start', v_ps, 'end', v_pe);
    v_change := '{}'::jsonb;
    foreach k in array array['orders', 'units', 'gross_sales', 'refunds', 'net_sales', 'avg_order_value', 'customers', 'new_customers'] loop
      v_change := v_change || jsonb_build_object(k, public.orbit_pct((v_now->>k)::numeric, (v_prev->>k)::numeric));
    end loop;
  end if;
  return jsonb_build_object('currency', v_cur,
    'available_currencies', (select coalesce(jsonb_agg(c order by c), '[]'::jsonb) from (select distinct currency::text as c from public.commerce_orders where workspace_id = p_ws) q),
    'range', jsonb_build_object('start', v_s, 'end', v_e), 'comparison', v_cmp, 'current', v_now, 'previous', v_prev, 'change', v_change,
    'catalog', (select jsonb_build_object('products', count(*), 'active', count(*) filter (where upper(status) = 'ACTIVE'),
                  'out_of_stock', count(*) filter (where upper(status) = 'ACTIVE' and total_inventory is not null and total_inventory <= 0))
                  from public.commerce_products where workspace_id = p_ws),
    'has_orders', exists(select 1 from public.commerce_orders where workspace_id = p_ws),
    'status', public.orbit_provider_status(p_ws, 'shopify'), 'is_demo', v_demo);
end $$;

create or replace function public.api_store_timeseries(p_ws uuid, p_from date default null, p_to date default null,
  p_interval text default null, p_currency text default null) returns jsonb
language plpgsql stable as $$
declare v_demo boolean := public.orbit_require(p_ws); v_s date; v_e date; v_int text; v_cur text; v_pts jsonb;
begin
  select s, e into v_s, v_e from public.orbit_range(p_from, p_to);
  v_int := public.orbit_interval(p_interval, v_s, v_e);
  v_cur := public.orbit_store_currency(p_ws, p_currency);
  with b as (select g::date as s from generate_series(date_trunc(v_int, v_s::timestamp), v_e::timestamp, ('1 ' || v_int)::interval) g),
  o as (select date_trunc(v_int, occurred_at at time zone 'UTC')::date as s, count(*) as orders, coalesce(sum(item_count), 0)::bigint as units,
               coalesce(sum(total_cents), 0)::bigint as gross, coalesce(sum(refunded_cents), 0)::bigint as refunds
          from public.commerce_orders
         where workspace_id = p_ws and currency = v_cur and not is_test and not is_cancelled
           and occurred_at >= public.orbit_ts(v_s) and occurred_at < public.orbit_ts(v_e + 1) group by 1)
  select coalesce(jsonb_agg(jsonb_build_object('period_start', b.s, 'orders', coalesce(o.orders, 0), 'units', coalesce(o.units, 0),
           'gross_sales', coalesce(o.gross, 0), 'refunds', coalesce(o.refunds, 0), 'net_sales', coalesce(o.gross, 0) - coalesce(o.refunds, 0),
           'avg_order_value', case when o.orders > 0 then round(o.gross::numeric / o.orders) end) order by b.s), '[]'::jsonb)
    into v_pts from b left join o on o.s = b.s;
  return jsonb_build_object('currency', v_cur, 'interval', v_int, 'range', jsonb_build_object('start', v_s, 'end', v_e), 'points', v_pts, 'is_demo', v_demo);
end $$;

-- The catalogue with what each product sold in the period (products with no sales show zeros).
create or replace function public.api_store_products(p_ws uuid, p_from date default null, p_to date default null, p_currency text default null,
  p_q text default null, p_sort text default 'revenue', p_limit int default 25, p_offset int default 0) returns jsonb
language plpgsql stable as $$
declare v_demo boolean := public.orbit_require(p_ws); v_s date; v_e date; v_cur text; v_lim int := least(greatest(coalesce(p_limit, 25), 1), 100);
  v_off int := least(greatest(coalesce(p_offset, 0), 0), 100000); v_q text := nullif(btrim(coalesce(p_q, '')), ''); v_sort text := coalesce(nullif(p_sort, ''), 'revenue');
  v_items jsonb; v_total bigint;
begin
  if v_sort not in ('revenue', 'units', 'title', 'inventory') then raise exception 'Invalid sort' using errcode = 'OR422'; end if;
  select s, e into v_s, v_e from public.orbit_range(p_from, p_to);
  v_cur := public.orbit_store_currency(p_ws, p_currency);
  with sales as (
    select i.product_id, max(i.title) as title, sum(i.quantity)::bigint as units, coalesce(sum(i.refunded_quantity), 0)::bigint as refunded_units,
           sum(i.total_cents - i.refunded_cents)::bigint as revenue, count(distinct i.order_id) as orders
      from public.commerce_order_items i join public.commerce_orders o on o.id = i.order_id
     where i.workspace_id = p_ws and o.currency = v_cur and not o.is_test and not o.is_cancelled
       and o.occurred_at >= public.orbit_ts(v_s) and o.occurred_at < public.orbit_ts(v_e + 1)
     group by i.product_id, case when i.product_id is null then i.title end),
  rws as (
    select p.id, p.title, p.status, p.vendor, p.product_type, p.total_inventory as inventory, p.price_min_cents, p.price_max_cents,
           coalesce(s.units, 0)::bigint as units, coalesce(s.refunded_units, 0)::bigint as refunded_units, coalesce(s.revenue, 0)::bigint as revenue,
           coalesce(s.orders, 0)::bigint as orders
      from public.commerce_products p left join sales s on s.product_id = p.id where p.workspace_id = p_ws
    union all
    select null::uuid, s.title, null, null, null, null::int, null::bigint, null::bigint, s.units, s.refunded_units, s.revenue, s.orders
      from sales s where s.product_id is null),
  f as (select * from rws where v_q is null or title ilike public.orbit_like(v_q) escape '!'),
  ranked as (
    select f.*, count(*) over () as total,
           row_number() over (order by case v_sort when 'revenue' then -revenue when 'units' then -units when 'inventory' then coalesce(inventory, 2147483647) else 0 end,
                                       case when v_sort = 'title' then lower(title) else '' end, lower(title), id) as rn
      from f)
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'title', title, 'status', status, 'vendor', vendor, 'product_type', product_type,
           'inventory', inventory, 'price_min_cents', price_min_cents, 'price_max_cents', price_max_cents, 'units', units,
           'refunded_units', refunded_units, 'revenue_cents', revenue, 'orders', orders) order by rn) filter (where rn > v_off and rn <= v_off + v_lim), '[]'::jsonb),
         coalesce(max(total), 0)
    into v_items, v_total from ranked;
  return jsonb_build_object('currency', v_cur, 'range', jsonb_build_object('start', v_s, 'end', v_e), 'items', v_items, 'total', v_total,
    'limit', v_lim, 'offset', v_off, 'is_demo', v_demo);
end $$;

create or replace function public.api_store_orders(p_ws uuid, p_from date default null, p_to date default null, p_q text default null,
  p_status text default null, p_currency text default null, p_limit int default 25, p_cursor text default null) returns jsonb
language plpgsql stable as $$
declare v_lim int := least(greatest(coalesce(p_limit, 25), 1), 100); v_lo timestamptz; v_hi timestamptz; v_s date; v_e date;
  v_c_ts timestamptz; v_c_id uuid; v_items jsonb; v_more boolean; v_last jsonb; v_q text := nullif(btrim(coalesce(p_q, '')), '');
  v_st text := lower(nullif(btrim(coalesce(p_status, '')), ''));
begin
  perform public.orbit_require(p_ws);
  if v_st is not null and v_st not in ('paid', 'pending', 'authorized', 'partially_paid', 'partially_refunded', 'refunded', 'voided', 'cancelled', 'unfulfilled', 'fulfilled') then
    raise exception 'Invalid status' using errcode = 'OR422'; end if;
  if p_from is not null or p_to is not null then
    v_e := coalesce(p_to, public.orbit_today()); v_s := coalesce(p_from, date '1970-01-01');
    if v_s > v_e then raise exception '''from'' must not be after ''to''' using errcode = 'OR422'; end if;
    v_lo := public.orbit_ts(v_s); v_hi := public.orbit_ts(v_e + 1);
  end if;
  if p_cursor is not null and p_cursor <> '' then
    begin
      v_c_ts := split_part(p_cursor, '|', 1)::timestamptz; v_c_id := split_part(p_cursor, '|', 2)::uuid;
    exception when others then raise exception 'Invalid cursor' using errcode = 'OR422'; end;
  end if;
  with rws as (
    select o.id, o.order_number, o.occurred_at, o.total_cents, o.refunded_cents, o.currency, o.item_count, o.financial_status, o.fulfillment_status,
           o.channel, o.is_cancelled, c.id as cid,
           coalesce(c.name, o.metadata->>'customer_name') as cname, coalesce(c.email, o.metadata->>'customer_email') as cemail
      from public.commerce_orders o left join public.customers c on c.id = o.customer_id
     where o.workspace_id = p_ws and not o.is_test
       and (v_lo is null or (o.occurred_at >= v_lo and o.occurred_at < v_hi))
       and (nullif(p_currency, '') is null or o.currency = lower(p_currency))
       and (v_st is null or case v_st
              when 'cancelled' then o.is_cancelled
              when 'unfulfilled' then not o.is_cancelled and coalesce(lower(o.fulfillment_status), 'unfulfilled') in ('unfulfilled', 'partial', 'partially_fulfilled', 'in_progress', 'on_hold')
              when 'fulfilled' then lower(o.fulfillment_status) = 'fulfilled'
              else lower(o.financial_status) = v_st end)
       and (v_q is null or o.order_number ilike public.orbit_like(v_q) escape '!' or coalesce(c.name, o.metadata->>'customer_name') ilike public.orbit_like(v_q) escape '!'
            or coalesce(c.email, o.metadata->>'customer_email') ilike public.orbit_like(v_q) escape '!')
       and (v_c_ts is null or (o.occurred_at, o.id) < (v_c_ts, v_c_id))
     order by o.occurred_at desc, o.id desc limit v_lim + 1),
  numbered as (select rws.*, row_number() over (order by occurred_at desc, id desc) as rn from rws)
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'order_number', order_number, 'occurred_at', occurred_at, 'total_cents', total_cents,
           'refunded_cents', refunded_cents, 'currency', currency, 'item_count', item_count, 'financial_status', financial_status,
           'fulfillment_status', fulfillment_status, 'channel', channel, 'is_cancelled', is_cancelled,
           'customer', case when cid is not null or cname is not null or cemail is not null then jsonb_build_object('id', cid, 'name', cname, 'email', cemail) end)
           order by rn) filter (where rn <= v_lim), '[]'::jsonb),
         count(*) > v_lim,
         (array_agg(jsonb_build_object('t', occurred_at, 'i', id) order by rn) filter (where rn = v_lim))[1]
    into v_items, v_more, v_last from numbered;
  return jsonb_build_object('items', v_items, 'next_cursor', case when v_more then (v_last->>'t') || '|' || (v_last->>'i') end);
end $$;

-- ============================================================ channel (YouTube): subscribers, growth, revenue
create or replace function public.orbit_channel_pick(p_ws uuid, p_channel uuid) returns uuid
language sql stable as $$
  select id from public.channels where workspace_id = p_ws and (p_channel is null or id = p_channel)
   order by (id = p_channel) desc nulls last, updated_at desc, id limit 1 $$;

create or replace function public.orbit_channel_totals(p_channel uuid, p_s date, p_e date, p_revenue boolean) returns jsonb
language sql stable as $$
  select jsonb_build_object('views', coalesce(sum(views), 0)::bigint, 'watch_hours', round(coalesce(sum(watch_minutes), 0) / 60.0, 1),
    'subs_gained', coalesce(sum(subs_gained), 0)::bigint, 'subs_lost', coalesce(sum(subs_lost), 0)::bigint,
    'net_subs', coalesce(sum(subs_gained - subs_lost), 0)::bigint,
    'revenue_cents', case when p_revenue and count(revenue_cents) > 0 then sum(revenue_cents)::bigint end,
    'days_with_data', count(*))
  from public.channel_daily where channel_id = p_channel and day >= p_s and day <= p_e $$;

create or replace function public.api_channel_summary(p_ws uuid, p_from date default null, p_to date default null,
  p_compare text default 'previous_period', p_channel uuid default null) returns jsonb
language plpgsql stable as $$
declare v_demo boolean := public.orbit_require(p_ws); v_s date; v_e date; v_ps date; v_pe date; v_id uuid := public.orbit_channel_pick(p_ws, p_channel);
  c public.channels; v_now jsonb; v_prev jsonb; v_change jsonb; v_cmp jsonb; k text; v_last date; v_first date;
begin
  select s, e into v_s, v_e from public.orbit_range(p_from, p_to);
  select ps, pe into v_ps, v_pe from public.orbit_comparison(v_s, v_e, coalesce(p_compare, 'previous_period'));
  if v_id is not null then
    select * into c from public.channels where id = v_id;
    v_now := public.orbit_channel_totals(v_id, v_s, v_e, c.revenue_enabled);
    if v_ps is not null then
      v_prev := public.orbit_channel_totals(v_id, v_ps, v_pe, c.revenue_enabled);
      v_cmp := jsonb_build_object('kind', coalesce(p_compare, 'previous_period'), 'start', v_ps, 'end', v_pe);
      v_change := '{}'::jsonb;
      foreach k in array array['views', 'watch_hours', 'subs_gained', 'net_subs', 'revenue_cents'] loop
        v_change := v_change || jsonb_build_object(k, public.orbit_pct((v_now->>k)::numeric, (v_prev->>k)::numeric));
      end loop;
    end if;
    select min(day), max(day) into v_first, v_last from public.channel_daily where channel_id = v_id;
  end if;
  return jsonb_build_object(
    'channels', (select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'title', x.title, 'handle', x.handle) order by x.title), '[]'::jsonb) from public.channels x where x.workspace_id = p_ws),
    'channel', case when v_id is null then null else jsonb_build_object('id', c.id, 'title', c.title, 'handle', c.handle, 'thumbnail_url', c.thumbnail_url,
        'subscribers', case when c.subscribers_hidden then null else c.subscriber_count end, 'subscribers_hidden', c.subscribers_hidden,
        'total_views', c.view_count, 'videos', c.video_count, 'revenue_enabled', c.revenue_enabled, 'currency', c.currency, 'stats_at', c.stats_at) end,
    'range', jsonb_build_object('start', v_s, 'end', v_e), 'comparison', v_cmp, 'current', v_now, 'previous', v_prev, 'change', v_change,
    'data_through', v_last, 'data_from', v_first, 'status', public.orbit_provider_status(p_ws, 'youtube'), 'is_demo', v_demo);
end $$;

-- Daily numbers grouped by day/week/month, plus the subscriber total at the end of each period.
-- The total is worked backwards from today's count using the net daily changes, so it is an estimate.
create or replace function public.api_channel_timeseries(p_ws uuid, p_from date default null, p_to date default null,
  p_interval text default null, p_channel uuid default null) returns jsonb
language plpgsql stable as $$
declare v_demo boolean := public.orbit_require(p_ws); v_s date; v_e date; v_int text; v_id uuid := public.orbit_channel_pick(p_ws, p_channel);
  c public.channels; v_pts jsonb := '[]'::jsonb;
begin
  select s, e into v_s, v_e from public.orbit_range(p_from, p_to);
  v_int := public.orbit_interval(p_interval, v_s, v_e);
  if v_id is not null then
    select * into c from public.channels where id = v_id;
    with b as (select g::date as s, least(((g + ('1 ' || v_int)::interval)::date - 1), v_e) as last_day
                 from generate_series(date_trunc(v_int, v_s::timestamp), v_e::timestamp, ('1 ' || v_int)::interval) g),
    d as (select date_trunc(v_int, day::timestamp)::date as s, sum(views)::bigint as views, sum(watch_minutes)::bigint as minutes, sum(subs_gained)::bigint as gained,
                 sum(subs_lost)::bigint as lost, case when c.revenue_enabled and count(revenue_cents) > 0 then sum(revenue_cents)::bigint end as revenue
            from public.channel_daily where channel_id = v_id and day >= v_s and day <= v_e group by 1)
    select coalesce(jsonb_agg(jsonb_build_object('period_start', b.s, 'views', coalesce(d.views, 0), 'watch_hours', round(coalesce(d.minutes, 0) / 60.0, 1),
             'subs_gained', coalesce(d.gained, 0), 'subs_lost', coalesce(d.lost, 0), 'net_subs', coalesce(d.gained, 0) - coalesce(d.lost, 0),
             'revenue_cents', d.revenue,
             'subscribers', case when c.subscribers_hidden or c.subscriber_count is null then null
                                 else c.subscriber_count - coalesce((select sum(x.subs_gained - x.subs_lost) from public.channel_daily x where x.channel_id = v_id and x.day > b.last_day), 0) end)
             order by b.s), '[]'::jsonb)
      into v_pts from b left join d on d.s = b.s;
  end if;
  return jsonb_build_object('interval', v_int, 'range', jsonb_build_object('start', v_s, 'end', v_e), 'points', v_pts,
    'subscribers_estimated', true, 'currency', c.currency, 'is_demo', v_demo);
end $$;

-- ============================================================ bank (Barclays): balances and transactions. Owners and admins only.
create or replace function public.api_bank_summary(p_ws uuid, p_from date default null, p_to date default null) returns jsonb
language plpgsql stable as $$
declare v_demo boolean := public.orbit_require(p_ws, array['owner', 'admin']); v_s date; v_e date;
begin
  select s, e into v_s, v_e from public.orbit_range(p_from, p_to);
  return jsonb_build_object(
    'accounts', (select coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'name', a.name, 'institution', a.institution, 'account_type', a.account_type,
                   'mask', a.mask, 'currency', a.currency, 'balance_cents', a.balance_cents, 'available_cents', a.available_cents,
                   'balance_type', a.balance_type, 'balance_at', a.balance_at) order by a.institution, a.name, a.id), '[]'::jsonb)
                   from public.bank_accounts a where a.workspace_id = p_ws),
    'balances', (select coalesce(jsonb_agg(jsonb_build_object('currency', currency, 'balance_cents', bal, 'available_cents', av, 'accounts', n) order by currency), '[]'::jsonb)
                   from (select currency::text as currency, sum(balance_cents)::bigint as bal, sum(available_cents)::bigint as av, count(*) as n
                           from public.bank_accounts where workspace_id = p_ws group by currency) g),
    'flow', (select coalesce(jsonb_agg(jsonb_build_object('currency', currency, 'money_in_cents', i, 'money_out_cents', o, 'net_cents', i - o, 'transactions', n) order by currency), '[]'::jsonb)
               from (select currency::text as currency, coalesce(sum(amount_cents) filter (where amount_cents > 0), 0)::bigint as i,
                            coalesce(-sum(amount_cents) filter (where amount_cents < 0), 0)::bigint as o, count(*) as n
                       from public.bank_transactions where workspace_id = p_ws and booked_at >= v_s and booked_at <= v_e group by currency) f),
    'range', jsonb_build_object('start', v_s, 'end', v_e),
    'has_transactions', exists(select 1 from public.bank_transactions where workspace_id = p_ws),
    'status', public.orbit_provider_status(p_ws, 'barclays'), 'is_demo', v_demo);
end $$;

-- Money in and out per period, with the balance at the end of each period. The balance is worked backwards from the
-- latest balance the bank reported, using the transactions after each date, so it is an estimate.
create or replace function public.api_bank_timeseries(p_ws uuid, p_from date default null, p_to date default null,
  p_interval text default null, p_currency text default null, p_account uuid default null) returns jsonb
language plpgsql stable as $$
declare v_demo boolean := public.orbit_require(p_ws, array['owner', 'admin']); v_s date; v_e date; v_int text; v_cur text; v_pts jsonb; v_anchor numeric;
begin
  select s, e into v_s, v_e from public.orbit_range(p_from, p_to);
  v_int := public.orbit_interval(p_interval, v_s, v_e);
  v_cur := coalesce(nullif(lower(p_currency), ''),
    (select a.currency::text from public.bank_accounts a where a.workspace_id = p_ws and (p_account is null or a.id = p_account)
      group by a.currency order by sum(abs(coalesce(a.balance_cents, 0))) desc, a.currency limit 1), 'gbp');
  select coalesce(sum(a.balance_cents), 0) into v_anchor from public.bank_accounts a
   where a.workspace_id = p_ws and a.currency = v_cur and (p_account is null or a.id = p_account);
  with b as (select g::date as s, least(((g + ('1 ' || v_int)::interval)::date - 1), v_e) as last_day
               from generate_series(date_trunc(v_int, v_s::timestamp), v_e::timestamp, ('1 ' || v_int)::interval) g),
  t as (select date_trunc(v_int, booked_at::timestamp)::date as s, coalesce(sum(amount_cents) filter (where amount_cents > 0), 0)::bigint as i,
               coalesce(-sum(amount_cents) filter (where amount_cents < 0), 0)::bigint as o, count(*) as n
          from public.bank_transactions where workspace_id = p_ws and currency = v_cur and (p_account is null or account_id = p_account)
           and booked_at >= v_s and booked_at <= v_e group by 1)
  select coalesce(jsonb_agg(jsonb_build_object('period_start', b.s, 'money_in_cents', coalesce(t.i, 0), 'money_out_cents', coalesce(t.o, 0),
           'net_cents', coalesce(t.i, 0) - coalesce(t.o, 0), 'transactions', coalesce(t.n, 0),
           'balance_cents', (v_anchor - coalesce((select sum(x.amount_cents) from public.bank_transactions x
                              where x.workspace_id = p_ws and x.currency = v_cur and (p_account is null or x.account_id = p_account) and x.booked_at > b.last_day), 0))::bigint)
           order by b.s), '[]'::jsonb)
    into v_pts from b left join t on t.s = b.s;
  return jsonb_build_object('currency', v_cur, 'interval', v_int, 'range', jsonb_build_object('start', v_s, 'end', v_e), 'points', v_pts,
    'balance_estimated', true, 'is_demo', v_demo);
end $$;

-- p_currency is last so calls that pass the arguments by position keep working; the page shows one currency at a time.
drop function if exists public.api_bank_transactions(uuid, uuid, date, date, text, text, int, text);
create or replace function public.api_bank_transactions(p_ws uuid, p_account uuid default null, p_from date default null, p_to date default null,
  p_direction text default null, p_q text default null, p_limit int default 25, p_cursor text default null, p_currency text default null) returns jsonb
language plpgsql stable as $$
declare v_lim int := least(greatest(coalesce(p_limit, 25), 1), 100); v_s date; v_e date; v_c_d date; v_c_id uuid; v_items jsonb; v_more boolean; v_last jsonb;
  v_q text := nullif(btrim(coalesce(p_q, '')), ''); v_dir text := lower(nullif(btrim(coalesce(p_direction, '')), ''));
  v_cur text := lower(nullif(btrim(coalesce(p_currency, '')), ''));
begin
  perform public.orbit_require(p_ws, array['owner', 'admin']);
  if v_dir is not null and v_dir not in ('in', 'out') then raise exception 'Invalid direction' using errcode = 'OR422'; end if;
  if p_from is not null or p_to is not null then
    v_e := coalesce(p_to, public.orbit_today()); v_s := coalesce(p_from, date '1970-01-01');
    if v_s > v_e then raise exception '''from'' must not be after ''to''' using errcode = 'OR422'; end if;
  end if;
  if p_cursor is not null and p_cursor <> '' then
    begin
      v_c_d := split_part(p_cursor, '|', 1)::date; v_c_id := split_part(p_cursor, '|', 2)::uuid;
    exception when others then raise exception 'Invalid cursor' using errcode = 'OR422'; end;
  end if;
  with rws as (
    select t.id, t.account_id, t.amount_cents, t.currency, t.booked_at, t.value_date, t.description, t.counterparty, t.reference, a.name as account_name, a.mask as account_mask
      from public.bank_transactions t join public.bank_accounts a on a.id = t.account_id
     where t.workspace_id = p_ws and (p_account is null or t.account_id = p_account) and (v_cur is null or t.currency = v_cur)
       and (v_s is null or (t.booked_at >= v_s and t.booked_at <= v_e))
       and (v_dir is null or (v_dir = 'in' and t.amount_cents > 0) or (v_dir = 'out' and t.amount_cents < 0))
       and (v_q is null or t.description ilike public.orbit_like(v_q) escape '!' or t.counterparty ilike public.orbit_like(v_q) escape '!'
            or t.reference ilike public.orbit_like(v_q) escape '!')
       and (v_c_d is null or (t.booked_at, t.id) < (v_c_d, v_c_id))
     order by t.booked_at desc, t.id desc limit v_lim + 1),
  numbered as (select rws.*, row_number() over (order by booked_at desc, id desc) as rn from rws)
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'account_id', account_id, 'account_name', account_name, 'account_mask', account_mask,
           'amount_cents', amount_cents, 'currency', currency, 'booked_at', booked_at, 'value_date', value_date, 'description', description,
           'counterparty', counterparty, 'reference', reference) order by rn) filter (where rn <= v_lim), '[]'::jsonb),
         count(*) > v_lim,
         (array_agg(jsonb_build_object('d', booked_at, 'i', id) order by rn) filter (where rn = v_lim))[1]
    into v_items, v_more, v_last from numbered;
  return jsonb_build_object('items', v_items, 'next_cursor', case when v_more then (v_last->>'d') || '|' || (v_last->>'i') end);
end $$;

-- ============================================================ development (GitHub): deployments, builds, commits, activity
-- Only repositories that are being tracked count. Deployments and CI runs are told apart by `kind`.
create or replace function public.orbit_dev_totals(p_ws uuid, p_s date, p_e date, p_repo uuid) returns jsonb
language plpgsql stable as $$
declare lo timestamptz := public.orbit_ts(p_s); hi timestamptz := public.orbit_ts(p_e + 1); r record; a record;
begin
  select count(*) filter (where d.kind = 'deploy') as deploys,
         count(*) filter (where d.kind = 'deploy' and d.status = 'successful') as deploy_ok,
         count(*) filter (where d.kind = 'deploy' and d.status = 'failed') as deploy_failed,
         count(*) filter (where d.kind = 'build') as builds,
         count(*) filter (where d.kind = 'build' and d.status = 'successful') as build_ok,
         count(*) filter (where d.kind = 'build' and d.status = 'failed') as build_failed,
         round(avg(d.duration_seconds) filter (where d.kind = 'build' and d.status in ('successful', 'failed')))::int as avg_build_seconds,
         round(avg(d.duration_seconds) filter (where d.kind = 'deploy' and d.status in ('successful', 'failed')))::int as avg_deploy_seconds,
         max(coalesce(d.started_at, d.queued_at)) filter (where d.kind = 'deploy') as last_deploy_at,
         max(coalesce(d.started_at, d.queued_at)) filter (where d.status = 'failed') as last_failure_at
    into r from public.deployments d join public.repositories x on x.id = d.repository_id and x.tracking_enabled
   where d.workspace_id = p_ws and coalesce(d.started_at, d.queued_at) >= lo and coalesce(d.started_at, d.queued_at) < hi and (p_repo is null or d.repository_id = p_repo);
  select count(*) filter (where y.type = 'commit') as commits, count(*) filter (where y.type = 'pull_request_opened') as prs_opened,
         count(*) filter (where y.type = 'pull_request_merged') as prs_merged, count(*) filter (where y.type = 'release') as releases,
         count(distinct y.actor) filter (where y.actor is not null and y.type in ('commit', 'pull_request_opened', 'pull_request_merged')) as contributors,
         round(avg(((y.metadata->>'hours_to_merge')::numeric)) filter (where y.type = 'pull_request_merged' and y.metadata ? 'hours_to_merge'), 1) as avg_merge_hours
    into a from public.repository_activity y join public.repositories x on x.id = y.repository_id and x.tracking_enabled
   where y.workspace_id = p_ws and y.occurred_at >= lo and y.occurred_at < hi and (p_repo is null or y.repository_id = p_repo);
  return jsonb_build_object('deployments', r.deploys, 'successful_deployments', r.deploy_ok, 'failed_deployments', r.deploy_failed,
    'deploy_success_rate_pct', case when r.deploy_ok + r.deploy_failed > 0 then round(r.deploy_ok::numeric / (r.deploy_ok + r.deploy_failed) * 100, 1) end,
    'deploys_per_week', round(r.deploys::numeric / greatest(p_e - p_s + 1, 1) * 7, 1),
    'avg_deploy_seconds', r.avg_deploy_seconds, 'last_deploy_at', r.last_deploy_at, 'last_failure_at', r.last_failure_at,
    'builds', r.builds, 'successful_builds', r.build_ok, 'failed_builds', r.build_failed,
    'build_success_rate_pct', case when r.build_ok + r.build_failed > 0 then round(r.build_ok::numeric / (r.build_ok + r.build_failed) * 100, 1) end,
    'avg_build_seconds', r.avg_build_seconds,
    'commits', a.commits, 'prs_opened', a.prs_opened, 'prs_merged', a.prs_merged, 'releases', a.releases, 'contributors', a.contributors,
    'avg_merge_hours', a.avg_merge_hours);
end $$;

create or replace function public.api_dev_summary(p_ws uuid, p_from date default null, p_to date default null,
  p_compare text default 'previous_period', p_repo uuid default null) returns jsonb
language plpgsql stable as $$
declare v_demo boolean := public.orbit_require(p_ws); v_s date; v_e date; v_ps date; v_pe date; v_now jsonb; v_prev jsonb; v_change jsonb; v_cmp jsonb; k text;
begin
  select s, e into v_s, v_e from public.orbit_range(p_from, p_to);
  select ps, pe into v_ps, v_pe from public.orbit_comparison(v_s, v_e, coalesce(p_compare, 'previous_period'));
  v_now := public.orbit_dev_totals(p_ws, v_s, v_e, p_repo);
  if v_ps is not null then
    v_prev := public.orbit_dev_totals(p_ws, v_ps, v_pe, p_repo);
    v_cmp := jsonb_build_object('kind', coalesce(p_compare, 'previous_period'), 'start', v_ps, 'end', v_pe);
    v_change := '{}'::jsonb;
    foreach k in array array['deployments', 'failed_deployments', 'builds', 'failed_builds', 'commits', 'prs_merged', 'contributors'] loop
      v_change := v_change || jsonb_build_object(k, public.orbit_pct((v_now->>k)::numeric, (v_prev->>k)::numeric));
    end loop;
  end if;
  return jsonb_build_object('range', jsonb_build_object('start', v_s, 'end', v_e), 'comparison', v_cmp, 'current', v_now, 'previous', v_prev, 'change', v_change,
    'repositories', (select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'full_name', r.full_name) order by r.full_name), '[]'::jsonb)
                       from public.repositories r where r.workspace_id = p_ws and r.tracking_enabled),
    'has_data', exists(select 1 from public.deployments where workspace_id = p_ws) or exists(select 1 from public.repository_activity where workspace_id = p_ws),
    'status', public.orbit_provider_status(p_ws, 'github'), 'is_demo', v_demo);
end $$;

create or replace function public.api_dev_timeseries(p_ws uuid, p_from date default null, p_to date default null,
  p_interval text default null, p_repo uuid default null) returns jsonb
language plpgsql stable as $$
declare v_demo boolean := public.orbit_require(p_ws); v_s date; v_e date; v_int text; v_pts jsonb; lo timestamptz; hi timestamptz;
begin
  select s, e into v_s, v_e from public.orbit_range(p_from, p_to);
  v_int := public.orbit_interval(p_interval, v_s, v_e); lo := public.orbit_ts(v_s); hi := public.orbit_ts(v_e + 1);
  with b as (select g::date as s from generate_series(date_trunc(v_int, v_s::timestamp), v_e::timestamp, ('1 ' || v_int)::interval) g),
  d as (select date_trunc(v_int, coalesce(x.started_at, x.queued_at) at time zone 'UTC')::date as s,
               count(*) filter (where x.kind = 'deploy') as deploys, count(*) filter (where x.kind = 'deploy' and x.status = 'failed') as deploy_failed,
               count(*) filter (where x.kind = 'build') as builds, count(*) filter (where x.kind = 'build' and x.status = 'failed') as build_failed
          from public.deployments x join public.repositories r on r.id = x.repository_id and r.tracking_enabled
         where x.workspace_id = p_ws and coalesce(x.started_at, x.queued_at) >= lo and coalesce(x.started_at, x.queued_at) < hi and (p_repo is null or x.repository_id = p_repo)
         group by 1),
  a as (select date_trunc(v_int, y.occurred_at at time zone 'UTC')::date as s, count(*) filter (where y.type = 'commit') as commits,
               count(*) filter (where y.type = 'pull_request_merged') as prs_merged, count(*) filter (where y.type = 'release') as releases
          from public.repository_activity y join public.repositories r on r.id = y.repository_id and r.tracking_enabled
         where y.workspace_id = p_ws and y.occurred_at >= lo and y.occurred_at < hi and (p_repo is null or y.repository_id = p_repo) group by 1)
  select coalesce(jsonb_agg(jsonb_build_object('period_start', b.s, 'deployments', coalesce(d.deploys, 0), 'failed_deployments', coalesce(d.deploy_failed, 0),
           'builds', coalesce(d.builds, 0), 'failed_builds', coalesce(d.build_failed, 0), 'commits', coalesce(a.commits, 0),
           'prs_merged', coalesce(a.prs_merged, 0), 'releases', coalesce(a.releases, 0)) order by b.s), '[]'::jsonb)
    into v_pts from b left join d on d.s = b.s left join a on a.s = b.s;
  return jsonb_build_object('interval', v_int, 'range', jsonb_build_object('start', v_s, 'end', v_e), 'points', v_pts, 'is_demo', v_demo);
end $$;

-- Deployments (p_kind = 'deploy') or CI runs (p_kind = 'build'), newest first.
create or replace function public.api_deployments(p_ws uuid, p_from date default null, p_to date default null, p_kind text default null,
  p_status text default null, p_repo uuid default null, p_q text default null, p_limit int default 25, p_cursor text default null) returns jsonb
language plpgsql stable as $$
declare v_lim int := least(greatest(coalesce(p_limit, 25), 1), 100); v_lo timestamptz; v_hi timestamptz; v_s date; v_e date; v_c_ts timestamptz; v_c_id uuid;
  v_items jsonb; v_more boolean; v_last jsonb; v_q text := nullif(btrim(coalesce(p_q, '')), ''); v_kind text := nullif(p_kind, ''); v_st text := nullif(p_status, '');
begin
  perform public.orbit_require(p_ws);
  if v_kind is not null and v_kind not in ('deploy', 'build') then raise exception 'Invalid kind' using errcode = 'OR422'; end if;
  if v_st is not null and v_st not in ('queued', 'in_progress', 'successful', 'failed', 'cancelled') then raise exception 'Invalid status' using errcode = 'OR422'; end if;
  if p_from is not null or p_to is not null then
    v_e := coalesce(p_to, public.orbit_today()); v_s := coalesce(p_from, date '1970-01-01');
    if v_s > v_e then raise exception '''from'' must not be after ''to''' using errcode = 'OR422'; end if;
    v_lo := public.orbit_ts(v_s); v_hi := public.orbit_ts(v_e + 1);
  end if;
  if p_cursor is not null and p_cursor <> '' then
    begin
      v_c_ts := split_part(p_cursor, '|', 1)::timestamptz; v_c_id := split_part(p_cursor, '|', 2)::uuid;
    exception when others then raise exception 'Invalid cursor' using errcode = 'OR422'; end;
  end if;
  with rws as (
    select d.id, d.kind, d.environment, d.workflow_name, d.branch, d.commit_sha, d.commit_message, d.triggered_by, d.status, d.queued_at, d.started_at, d.completed_at,
           d.duration_seconds, d.failure_message, d.run_url, coalesce(d.started_at, d.queued_at, d.created_at) as ts, r.id as rid, r.full_name as repo
      from public.deployments d join public.repositories r on r.id = d.repository_id and r.tracking_enabled
     where d.workspace_id = p_ws
       and (v_kind is null or d.kind = v_kind) and (v_st is null or d.status = v_st) and (p_repo is null or d.repository_id = p_repo)
       and (v_lo is null or (coalesce(d.started_at, d.queued_at, d.created_at) >= v_lo and coalesce(d.started_at, d.queued_at, d.created_at) < v_hi))
       and (v_q is null or d.commit_message ilike public.orbit_like(v_q) escape '!' or d.branch ilike public.orbit_like(v_q) escape '!'
            or d.workflow_name ilike public.orbit_like(v_q) escape '!' or r.full_name ilike public.orbit_like(v_q) escape '!' or d.triggered_by ilike public.orbit_like(v_q) escape '!')
       and (v_c_ts is null or (coalesce(d.started_at, d.queued_at, d.created_at), d.id) < (v_c_ts, v_c_id))
     order by coalesce(d.started_at, d.queued_at, d.created_at) desc, d.id desc limit v_lim + 1),
  numbered as (select rws.*, row_number() over (order by ts desc, id desc) as rn from rws)
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'kind', kind, 'repository', jsonb_build_object('id', rid, 'full_name', repo), 'environment', environment,
           'workflow_name', workflow_name, 'branch', branch, 'commit_sha', commit_sha, 'commit_message', commit_message, 'triggered_by', triggered_by,
           'status', status, 'at', ts, 'queued_at', queued_at, 'started_at', started_at, 'completed_at', completed_at, 'duration_seconds', duration_seconds,
           'failure_message', failure_message, 'run_url', run_url) order by rn) filter (where rn <= v_lim), '[]'::jsonb),
         count(*) > v_lim,
         (array_agg(jsonb_build_object('t', ts, 'i', id) order by rn) filter (where rn = v_lim))[1]
    into v_items, v_more, v_last from numbered;
  return jsonb_build_object('items', v_items, 'next_cursor', case when v_more then (v_last->>'t') || '|' || (v_last->>'i') end);
end $$;

-- Commits, pull requests and releases, newest first.
create or replace function public.api_dev_activity(p_ws uuid, p_from date default null, p_to date default null, p_type text default null,
  p_repo uuid default null, p_q text default null, p_limit int default 25, p_cursor text default null) returns jsonb
language plpgsql stable as $$
declare v_lim int := least(greatest(coalesce(p_limit, 25), 1), 100); v_lo timestamptz; v_hi timestamptz; v_s date; v_e date; v_c_ts timestamptz; v_c_id uuid;
  v_items jsonb; v_more boolean; v_last jsonb; v_q text := nullif(btrim(coalesce(p_q, '')), ''); v_type text := nullif(p_type, '');
begin
  perform public.orbit_require(p_ws);
  if v_type is not null and v_type not in ('commit', 'pull_request_opened', 'pull_request_merged', 'release') then raise exception 'Invalid type' using errcode = 'OR422'; end if;
  if p_from is not null or p_to is not null then
    v_e := coalesce(p_to, public.orbit_today()); v_s := coalesce(p_from, date '1970-01-01');
    if v_s > v_e then raise exception '''from'' must not be after ''to''' using errcode = 'OR422'; end if;
    v_lo := public.orbit_ts(v_s); v_hi := public.orbit_ts(v_e + 1);
  end if;
  if p_cursor is not null and p_cursor <> '' then
    begin
      v_c_ts := split_part(p_cursor, '|', 1)::timestamptz; v_c_id := split_part(p_cursor, '|', 2)::uuid;
    exception when others then raise exception 'Invalid cursor' using errcode = 'OR422'; end;
  end if;
  with rws as (
    select y.id, y.type, y.actor, y.ref, y.external_id, y.occurred_at, y.metadata->>'title' as title, y.metadata->>'url' as url, r.id as rid, r.full_name as repo
      from public.repository_activity y join public.repositories r on r.id = y.repository_id and r.tracking_enabled
     where y.workspace_id = p_ws and (v_type is null or y.type = v_type) and (p_repo is null or y.repository_id = p_repo)
       and (v_lo is null or (y.occurred_at >= v_lo and y.occurred_at < v_hi))
       and (v_q is null or y.metadata->>'title' ilike public.orbit_like(v_q) escape '!' or y.actor ilike public.orbit_like(v_q) escape '!' or r.full_name ilike public.orbit_like(v_q) escape '!')
       and (v_c_ts is null or (y.occurred_at, y.id) < (v_c_ts, v_c_id))
     order by y.occurred_at desc, y.id desc limit v_lim + 1),
  numbered as (select rws.*, row_number() over (order by occurred_at desc, id desc) as rn from rws)
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'type', type, 'actor', actor, 'ref', ref, 'external_id', external_id, 'occurred_at', occurred_at,
           'title', title, 'url', url, 'repository', jsonb_build_object('id', rid, 'full_name', repo)) order by rn) filter (where rn <= v_lim), '[]'::jsonb),
         count(*) > v_lim,
         (array_agg(jsonb_build_object('t', occurred_at, 'i', id) order by rn) filter (where rn = v_lim))[1]
    into v_items, v_more, v_last from numbered;
  return jsonb_build_object('items', v_items, 'next_cursor', case when v_more then (v_last->>'t') || '|' || (v_last->>'i') end);
end $$;

-- Repositories with a month of figures each, and whether BLOOM is tracking them.
create or replace function public.api_repositories(p_ws uuid) returns jsonb
language plpgsql stable as $$
declare v_demo boolean := public.orbit_require(p_ws); v_out jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'full_name', r.full_name, 'html_url', r.html_url, 'default_branch', r.default_branch, 'is_private', r.is_private,
           'is_archived', r.is_archived, 'tracking_enabled', r.tracking_enabled, 'pushed_at', r.pushed_at,
           'deployments_30d', (select count(*) from public.deployments d where d.repository_id = r.id and d.kind = 'deploy' and coalesce(d.started_at, d.queued_at) >= now() - interval '30 days'),
           'failed_builds_30d', (select count(*) from public.deployments d where d.repository_id = r.id and d.kind = 'build' and d.status = 'failed' and coalesce(d.started_at, d.queued_at) >= now() - interval '30 days'),
           'commits_30d', (select count(*) from public.repository_activity y where y.repository_id = r.id and y.type = 'commit' and y.occurred_at >= now() - interval '30 days'))
           order by r.tracking_enabled desc, r.full_name), '[]'::jsonb) into v_out
    from public.repositories r where r.workspace_id = p_ws;
  return jsonb_build_object('items', v_out, 'is_demo', v_demo);
end $$;

create or replace function public.api_set_repository_tracking(p_ws uuid, p_repo uuid, p_enabled boolean) returns void
language plpgsql security definer set search_path = public as $$
declare v_demo boolean := public.orbit_require(p_ws, array['owner', 'admin']);
begin
  if v_demo then raise exception 'Demo workspaces can''t be edited' using errcode = 'OR409'; end if;
  update public.repositories set tracking_enabled = coalesce(p_enabled, true) where id = p_repo and workspace_id = p_ws;
  if not found then raise exception 'Repository not found' using errcode = 'OR404'; end if;
end $$;

-- ============================================================ sample data for the demo workspace
-- The demo workspace already has invented customers and payments (migration 0005). This gives its new pages something to show too.
-- Everything here is invented, carries no real names or links, and exists only in workspaces marked as demos.
create or replace function public.svc_seed_demo_extras(p_ws uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_today date := public.orbit_today(); v_ch uuid; v_a1 uuid; v_a2 uuid; v_s1 bigint; v_s2 bigint;
  v_first text[] := array['Ada','Ben','Cleo','Dev','Esme','Finn','Gita','Hugo','Ines','Jonah','Kira','Leo','Maya','Noor','Omar','Pia','Quinn','Rafa','Sana','Theo'];
  v_last text[] := array['Archer','Bose','Cole','Duarte','Ellis','Fraser','Gupta','Hale','Ito','Jain','Khan','Lund','Mora','Nash','Ortiz','Park','Reyes','Silva','Tran','Voss'];
  v_msgs text[] := array['Fix rounding on the checkout total','Add search to the products page','Speed up the dashboard query','Update dependencies','Tidy the settings screen',
    'Handle empty states in reports','Fix flaky test in billing','Improve error messages on sign-in','Add CSV export','Cache the pricing lookup','Refactor the order form','Fix typo in onboarding email'];
  v_actors text[] := array['ada','ben','cleo','dev'];
begin
  if exists (select 1 from public.channels where workspace_id = p_ws) then return; end if;
  perform setseed(0.77);

  -- ---------------------------------------------------------------- shop: 12 products, ~1,800 orders over 14 months
  insert into public.commerce_products(workspace_id, source, external_id, title, status, vendor, product_type, total_inventory, price_min_cents, price_max_cents, currency, created_at_source, metadata)
  select p_ws, 'demo', 'demo_prod_' || t.n, t.title, 'ACTIVE', 'Sample goods', t.kind, t.inv, t.price, t.price, 'usd', now() - make_interval(days => 430 - t.n * 7), '{"demo": true}'
    from (values (1, 'Ceramic mug', 'Homeware', 64, 1800), (2, 'Canvas tote', 'Bags', 120, 2400), (3, 'Linen apron', 'Kitchen', 41, 3800), (4, 'Notebook set', 'Stationery', 210, 1600),
                 (5, 'Desk plant', 'Home', 18, 2900), (6, 'Candle trio', 'Home', 77, 4200), (7, 'Tea sampler', 'Kitchen', 95, 2200), (8, 'Wall print', 'Art', 33, 3500),
                 (9, 'Enamel pin set', 'Accessories', 150, 1200), (10, 'Wool beanie', 'Accessories', 0, 2600), (11, 'Travel flask', 'Homeware', 52, 3200),
                 (12, 'Gift card', 'Gift cards', 999, 5000)) as t(n, title, kind, inv, price);

  with seeds as (
    select n, gen_random_uuid() as oid, floor(420 * power(random(), 1.7))::int as days_ago, (random() * 86399)::int as secs, 1 + floor(random() * 3)::int as n_lines,
           random() as r_disc, random() as r_ref, random() as r_cancel, random() as r_chan, random() as r_ful,
           v_first[1 + floor(random() * 20)::int] as fn, v_last[1 + floor(random() * 20)::int] as ln
      from generate_series(1, 1800) n),
  lines as (
    select s.n, l, 1 + floor(random() * 12)::int as pn, 1 + (random() > 0.78)::int + (random() > 0.95)::int as qty
      from seeds s cross join lateral generate_series(1, s.n_lines) l),
  priced as (
    select ln.n, ln.l, ln.qty, p.id as product_id, p.external_id as product_ext, p.title, p.price_min_cents as price, ln.qty * p.price_min_cents as line_total
      from lines ln join public.commerce_products p on p.workspace_id = p_ws and p.external_id = 'demo_prod_' || ln.pn),
  agg as (select n, sum(qty)::int as units, sum(line_total) as subtotal, sum(line_total) filter (where l = 1) as first_line from priced group by n),
  ord as (
    select s.*, a.units, a.subtotal, a.first_line,
           case when s.r_disc < 0.15 then round(a.subtotal * 0.1) else 0 end as discount,
           case when a.subtotal >= 6000 then 0 else 500 end as shipping,
           least((v_today - s.days_ago)::timestamp + make_interval(secs => s.secs), (now() - interval '1 minute') at time zone 'UTC') as ts
      from seeds s join agg a on a.n = s.n),
  ord2 as (
    select o.*, round((o.subtotal - o.discount) * 0.08) as tax, (o.subtotal - o.discount + o.shipping + round((o.subtotal - o.discount) * 0.08)) as total,
           (o.r_cancel < 0.02) as cancelled
      from ord o),
  ord3 as (
    select o.*, case when o.cancelled then 0 when o.r_ref < 0.04 then o.total when o.r_ref < 0.07 then o.first_line - round(o.first_line * o.discount::numeric / nullif(o.subtotal, 0)) else 0 end as refunded
      from ord2 o),
  ins as (
    insert into public.commerce_orders(id, workspace_id, source, external_id, order_number, currency, total_cents, subtotal_cents, tax_cents, shipping_cents, discount_cents,
        refunded_cents, item_count, financial_status, fulfillment_status, channel, is_cancelled, is_test, occurred_at, metadata)
    select o.oid, p_ws, 'demo', 'demo_order_' || o.n, '#' || (1000 + o.n), 'usd', o.total, o.subtotal - o.discount, o.tax, o.shipping, o.discount, o.refunded, o.units,
           case when o.cancelled then 'voided' when o.refunded >= o.total and o.total > 0 then 'refunded' when o.refunded > 0 then 'partially_refunded' else 'paid' end,
           case when o.cancelled then null when o.days_ago <= 2 and o.r_ful < 0.6 then 'unfulfilled' else 'fulfilled' end,
           case when o.r_chan < 0.78 then 'Online Store' when o.r_chan < 0.9 then 'Shop' else 'Point of Sale' end,
           o.cancelled, false, o.ts at time zone 'UTC',
           jsonb_build_object('demo', true, 'customer_name', o.fn || ' ' || o.ln, 'customer_email', lower(o.fn || '.' || o.ln || '.' || o.n) || '@example.com')
      from ord3 o returning id)
  insert into public.commerce_order_items(workspace_id, order_id, product_id, external_id, product_external_id, title, quantity, unit_price_cents, total_cents,
      refunded_quantity, refunded_cents, currency, occurred_at)
  select p_ws, o.oid, pr.product_id, 'demo_line_' || o.n || '_' || pr.l, pr.product_ext, pr.title, pr.qty, pr.price,
         pr.line_total - case when o.discount > 0 then round(pr.line_total * o.discount::numeric / nullif(o.subtotal, 0)) else 0 end,
         case when o.cancelled then 0 when o.r_ref < 0.04 then pr.qty when o.r_ref < 0.07 and pr.l = 1 then pr.qty else 0 end,
         case when o.cancelled then 0 when o.r_ref < 0.04 or (o.r_ref < 0.07 and pr.l = 1)
              then pr.line_total - case when o.discount > 0 then round(pr.line_total * o.discount::numeric / nullif(o.subtotal, 0)) else 0 end else 0 end,
         'usd', o.ts at time zone 'UTC'
    from ord3 o join priced pr on pr.n = o.n;

  -- ---------------------------------------------------------------- channel: 14 months of daily numbers (the newest 3 days aren't reported yet, as on YouTube)
  insert into public.channels(workspace_id, platform, external_id, title, handle, subscriber_count, view_count, video_count, revenue_enabled, currency, stats_at)
  values (p_ws, 'youtube', 'demo_channel', 'Demo channel (sample data)', '@demo-channel', 0, 0, 64, true, 'usd', now()) returning id into v_ch;
  insert into public.channel_daily(workspace_id, channel_id, day, views, watch_minutes, subs_gained, subs_lost, revenue_cents)
  select p_ws, v_ch, x.d, x.v, round(x.v * (2.6 + random() * 1.6)), round(x.v * (0.004 + random() * 0.004)), round(x.v * 0.0007 * random() * 2), round(x.v * (0.28 + random() * 0.18))
    from (select (v_today - 3 - g) as d,
                 greatest(40, round((600 + (420 - g) * 3.2) * (0.75 + random() * 0.6) * (case when extract(dow from (v_today - 3 - g)) in (0, 6) then 0.8 else 1 end)))::bigint as v
            from generate_series(0, 419) g) x;
  update public.channels set subscriber_count = 2500 + (select sum(subs_gained - subs_lost) from public.channel_daily where channel_id = v_ch),
                             view_count = 40000 + (select sum(views) from public.channel_daily where channel_id = v_ch) where id = v_ch;

  -- ---------------------------------------------------------------- bank: two accounts, about 200 days of transactions
  insert into public.bank_accounts(workspace_id, external_id, institution, name, account_type, mask, currency, balance_cents, available_cents, balance_type, balance_at)
  values (p_ws, 'demo_acc_1', 'Sample bank', 'Business current account (sample)', 'Current', '4821', 'gbp', 0, 0, 'closingBooked', now()) returning id into v_a1;
  insert into public.bank_accounts(workspace_id, external_id, institution, name, account_type, mask, currency, balance_cents, available_cents, balance_type, balance_at)
  values (p_ws, 'demo_acc_2', 'Sample bank', 'Business savings (sample)', 'Savings', '9034', 'gbp', 0, 0, 'closingBooked', now()) returning id into v_a2;

  insert into public.bank_transactions(workspace_id, account_id, external_id, amount_cents, currency, booked_at, value_date, description, counterparty)
  select p_ws, v_a1, 'demo_btx_' || gen_random_uuid(), t.amt, 'gbp', t.d, t.d, t.descr, t.who from (
    -- customer payments in
    select (v_today - g) as d, round(15000 + random() * 165000)::bigint as amt, 'Faster payment received' as descr,
           (array['Northwind Studio','Harbour & Co','Brightside Ltd','Oak Street Labs','Pinecone Retail','Copperfield Partners'])[1 + floor(random() * 6)::int] as who
      from generate_series(0, 199) g cross join generate_series(1, 2) k where random() < 0.27
    union all
    -- day-to-day spending
    select (v_today - g), -round(900 + random() * 14000)::bigint, 'Card payment',
           (array['Cloud hosting','Design software','Team lunch','Accounting software','Office supplies','Online ads','Domain renewals'])[1 + floor(random() * 7)::int]
      from generate_series(0, 199) g cross join generate_series(1, 2) k where random() < 0.4 and extract(dow from (v_today - g)) not in (0, 6)
    union all select (v_today - g), -85000, 'Standing order', 'Office rent' from generate_series(0, 199) g where extract(day from (v_today - g)) = 1
    union all select (v_today - g), -750000, 'Bulk payment', 'Payroll' from generate_series(0, 199) g where extract(day from (v_today - g)) = 28
    union all select (v_today - g), -300000, 'Faster payment sent', 'Contractors' from generate_series(0, 199) g where extract(day from (v_today - g)) = 15
    union all select (v_today - g), -32000, 'Direct debit', 'Cloud hosting' from generate_series(0, 199) g where extract(day from (v_today - g)) = 3
  ) t where t.d <= v_today;
  insert into public.bank_transactions(workspace_id, account_id, external_id, amount_cents, currency, booked_at, value_date, description, counterparty)
  select p_ws, v_a2, 'demo_btx_' || gen_random_uuid(), case when extract(day from (v_today - g)) = 5 then 100000 else 1800 end, 'gbp', v_today - g, v_today - g,
         case when extract(day from (v_today - g)) = 5 then 'Transfer from current account' else 'Interest paid' end,
         case when extract(day from (v_today - g)) = 5 then 'Business current account' else 'Sample bank' end
    from generate_series(0, 199) g where extract(day from (v_today - g)) in (5, 20);
  select coalesce(sum(amount_cents), 0) into v_s1 from public.bank_transactions where account_id = v_a1;
  select coalesce(sum(amount_cents), 0) into v_s2 from public.bank_transactions where account_id = v_a2;
  update public.bank_accounts set balance_cents = 1800000 + v_s1, available_cents = 1800000 + v_s1 where id = v_a1;
  update public.bank_accounts set balance_cents = 2500000 + v_s2, available_cents = 2500000 + v_s2 where id = v_a2;

  -- ---------------------------------------------------------------- development: three repositories, about six months of activity
  insert into public.repositories(workspace_id, provider, external_id, full_name, default_branch, html_url, is_private, pushed_at)
  values (p_ws, 'github', 'demo_repo_1', 'demo-org/web-app', 'main', null, true, now()), (p_ws, 'github', 'demo_repo_2', 'demo-org/api', 'main', null, true, now()),
         (p_ws, 'github', 'demo_repo_3', 'demo-org/docs-site', 'main', null, false, now());

  insert into public.deployments(workspace_id, repository_id, provider, external_id, kind, environment, workflow_name, branch, commit_sha, commit_message, triggered_by, status,
      queued_at, started_at, completed_at, failure_message)
  select p_ws, q.repo_id, 'github_actions', 'demo_run_' || gen_random_uuid(), q.kind, case when q.kind = 'deploy' then 'production' end, case when q.kind = 'deploy' then 'Deploy' else 'CI' end,
         case when q.kind = 'deploy' then 'main' else (array['main', 'main', 'feature/search', 'fix/login', 'chore/deps'])[1 + floor(random() * 5)::int] end,
         substr(md5(random()::text) || md5(random()::text), 1, 40), v_msgs[1 + floor(random() * 12)::int], v_actors[1 + floor(random() * 4)::int],
         q.status, q.ts, q.ts, q.ts + make_interval(secs => q.dur),
         case when q.status = 'failed' then (array['Tests failed: 2 failing', 'Build step exited with code 1', 'Type check failed', 'Deploy health check timed out'])[1 + floor(random() * 4)::int] end
    from (
      select r.id as repo_id, k.kind, least((v_today - g)::timestamp + make_interval(secs => 32400 + floor(random() * 32400)::int), (now() - interval '5 minutes') at time zone 'UTC') as ts,
             case when k.kind = 'deploy' then case when random() < 0.06 then 'failed' when random() < 0.03 then 'cancelled' else 'successful' end
                  else case when random() < 0.12 then 'failed' when random() < 0.03 then 'cancelled' else 'successful' end end as status,
             case when k.kind = 'deploy' then 90 + floor(random() * 330)::int else 60 + floor(random() * 540)::int end as dur
        from public.repositories r cross join generate_series(0, 179) g
        cross join (values ('deploy', 0.5), ('deploy', 0.12), ('build', 0.85), ('build', 0.6), ('build', 0.3)) as k(kind, p)
       where r.workspace_id = p_ws and r.external_id like 'demo_repo_%' and random() < (case when extract(dow from (v_today - g)) in (0, 6) then k.p * 0.15 else k.p end)
    ) q;

  insert into public.repository_activity(workspace_id, repository_id, type, actor, ref, external_id, occurred_at, metadata)
  select p_ws, r.id, 'commit', v_actors[1 + floor(random() * 4)::int], 'main', substr(md5(random()::text) || md5(random()::text), 1, 40),
         least((v_today - g)::timestamp + make_interval(secs => 28800 + floor(random() * 43200)::int), (now() - interval '5 minutes') at time zone 'UTC'),
         jsonb_build_object('title', v_msgs[1 + floor(random() * 12)::int])
    from public.repositories r cross join generate_series(0, 179) g cross join generate_series(1, 4) k
   where r.workspace_id = p_ws and r.external_id like 'demo_repo_%' and k <= floor(random() * (case when extract(dow from (v_today - g)) in (0, 6) then 2 else 5 end))::int;

  with prs as (
    select r.id as repo_id, g, k, gen_random_uuid() as pid, v_actors[1 + floor(random() * 4)::int] as actor, v_msgs[1 + floor(random() * 12)::int] as title,
           (v_today - g)::timestamp + make_interval(secs => 32400 + floor(random() * 25200)::int) as opened, 2 + floor(random() * 70)::int as hours, random() < 0.86 as merged
      from public.repositories r cross join generate_series(1, 179) g cross join generate_series(1, 2) k
     where r.workspace_id = p_ws and r.external_id like 'demo_repo_%' and random() < 0.12)
  insert into public.repository_activity(workspace_id, repository_id, type, actor, ref, external_id, occurred_at, metadata)
  select p_ws, repo_id, 'pull_request_opened', actor, 'main', 'demo_pr_' || pid, opened, jsonb_build_object('title', title) from prs where opened < now() at time zone 'UTC'
  union all
  select p_ws, repo_id, 'pull_request_merged', actor, 'main', 'demo_pr_' || pid, opened + make_interval(hours => hours), jsonb_build_object('title', title, 'hours_to_merge', hours)
    from prs where merged and opened + make_interval(hours => hours) < now() at time zone 'UTC';

  insert into public.repository_activity(workspace_id, repository_id, type, actor, ref, external_id, occurred_at, metadata)
  select p_ws, r.id, 'release', 'ada', 'v1.' || m, 'demo_rel_' || r.external_id || '_' || m, (v_today - 150 + m * 28)::timestamp + interval '15 hours', jsonb_build_object('title', 'v1.' || m)
    from public.repositories r cross join generate_series(0, 5) m
   where r.workspace_id = p_ws and r.external_id in ('demo_repo_1', 'demo_repo_2') and (v_today - 150 + m * 28)::timestamp + interval '15 hours' < now() at time zone 'UTC';
end $$;

-- New demo workspaces get the sample data as they are created, whichever way they are created.
create or replace function public.svc_demo_extras_trg() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.is_demo then perform public.svc_seed_demo_extras(new.id); end if;
  return new;
end $$;
drop trigger if exists workspaces_demo_extras on public.workspaces;
create trigger workspaces_demo_extras after insert on public.workspaces
  for each row when (new.is_demo) execute function public.svc_demo_extras_trg();

-- Demo workspaces that already exist get it too (no effect on real workspaces).
do $$
declare w record;
begin
  for w in select id from public.workspaces x where x.is_demo and not exists (select 1 from public.channels c where c.workspace_id = x.id) loop
    perform public.svc_seed_demo_extras(w.id);
  end loop;
end $$;

-- ============================================================ permissions
-- svc_* and ingest_* are for the BLOOM server only (the service-role key). api_* and orbit_* are for signed-in users.
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig, p.proname as name from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and (p.proname like 'api\_%' or p.proname like 'orbit\_%' or p.proname like 'svc\_%' or p.proname like 'ingest\_%') loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    if f.name like 'svc\_%' or f.name like 'ingest\_%' then
      execute format('grant execute on function %s to service_role', f.sig);
    else
      execute format('grant execute on function %s to authenticated', f.sig);
    end if;
  end loop;
end $$;

-- Browsers can read what the pages need through row-level security; secrets and raw webhook payloads stay unreachable.
grant select on public.connected_integrations, public.repositories, public.repository_activity, public.deployments, public.sync_runs to authenticated;
revoke all on public.integration_secrets from anon, authenticated;
revoke all on public.webhook_events from anon, authenticated;

-- Make the new functions visible to the API straight away.
notify pgrst, 'reload schema';
