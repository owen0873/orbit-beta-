-- ORBIT core schema (Phase 2). Target: Supabase / PostgreSQL 15+.
-- Idempotent where practical. Review against any tables you already have before applying.
-- Backend (FastAPI) writes with the service-role key; the browser only ever reads via RLS.

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------- helpers
create or replace function public.set_updated_at() returns trigger
language plpgsql as $$ begin new.updated_at = now(); return new; end $$;

-- ---------------------------------------------------------------- tenancy
create table if not exists public.workspaces (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (length(trim(name)) between 1 and 120),
  slug        text unique,
  owner_id    uuid not null references auth.users(id) on delete restrict,
  is_demo     boolean not null default false,  -- demo workspaces hold clearly labelled sample data only
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create table if not exists public.workspace_members (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id      uuid not null references auth.users(id) on delete cascade,
  role         text not null default 'member' check (role in ('owner','admin','member','viewer')),
  created_at   timestamptz not null default now(),
  primary key (workspace_id, user_id)
);
create index if not exists workspace_members_user_idx on public.workspace_members(user_id);

-- SECURITY DEFINER so policies can check membership without recursing into RLS.
create or replace function public.is_workspace_member(ws uuid, roles text[] default null)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.workspace_members m
    where m.workspace_id = ws and m.user_id = auth.uid()
      and (roles is null or m.role = any(roles))
  );
$$;

create or replace function public.add_owner_membership() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.workspace_members(workspace_id, user_id, role)
  values (new.id, new.owner_id, 'owner') on conflict do nothing;
  return new;
end $$;

drop trigger if exists workspaces_owner_member on public.workspaces;
create trigger workspaces_owner_member after insert on public.workspaces
  for each row execute function public.add_owner_membership();
drop trigger if exists workspaces_updated on public.workspaces;
create trigger workspaces_updated before update on public.workspaces
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------- integrations
-- Non-secret connection state (readable by members).
create table if not exists public.connected_integrations (
  id                  uuid primary key default gen_random_uuid(),
  workspace_id        uuid not null references public.workspaces(id) on delete cascade,
  provider            text not null check (provider in ('stripe','github','vercel','render')),
  status              text not null default 'pending' check (status in ('pending','connected','error','disconnected')),
  external_account_id text,               -- Stripe account id, GitHub installation id, ...
  display_name        text,
  last_synced_at      timestamptz,
  last_error          text,
  sync_cursor         jsonb not null default '{}'::jsonb,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  unique (workspace_id, provider, external_account_id)
);
create index if not exists connected_integrations_ws_idx on public.connected_integrations(workspace_id, provider);
drop trigger if exists connected_integrations_updated on public.connected_integrations;
create trigger connected_integrations_updated before update on public.connected_integrations
  for each row execute function public.set_updated_at();

-- Secrets live in their own table: RLS on with NO policies = unreachable from anon/authenticated.
-- Only the service role (backend) can read or write. Encrypt values at the app layer (e.g. Fernet) before storing.
create table if not exists public.integration_secrets (
  integration_id            uuid primary key references public.connected_integrations(id) on delete cascade,
  credentials_encrypted     text,         -- API key / OAuth token, encrypted by the backend
  webhook_secret_encrypted  text,         -- per-integration signing secret, encrypted by the backend
  updated_at                timestamptz not null default now()
);

-- ---------------------------------------------------------------- customers
create table if not exists public.customers (
  id                   uuid primary key default gen_random_uuid(),
  workspace_id         uuid not null references public.workspaces(id) on delete cascade,
  integration_id       uuid references public.connected_integrations(id) on delete set null,
  source               text not null default 'stripe',   -- 'stripe' now; CRMs later
  external_id          text not null,
  name                 text,
  email                text,
  first_purchase_at    timestamptz,
  last_activity_at     timestamptz,
  lifetime_spend_cents bigint not null default 0,
  purchase_count       integer not null default 0,
  subscription_status  text,
  churned_at           timestamptz,
  metadata             jsonb not null default '{}'::jsonb,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  unique (workspace_id, source, external_id)
);
create index if not exists customers_ws_created_idx on public.customers(workspace_id, created_at desc);
create index if not exists customers_ws_email_idx   on public.customers(workspace_id, lower(email));
create index if not exists customers_ws_activity_idx on public.customers(workspace_id, last_activity_at desc);
drop trigger if exists customers_updated on public.customers;
create trigger customers_updated before update on public.customers
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------- revenue
create table if not exists public.revenue_subscriptions (
  id                    uuid primary key default gen_random_uuid(),
  workspace_id          uuid not null references public.workspaces(id) on delete cascade,
  integration_id        uuid references public.connected_integrations(id) on delete set null,
  customer_id           uuid references public.customers(id) on delete set null,
  source                text not null default 'stripe',
  external_id           text not null,
  status                text not null check (status in ('trialing','active','past_due','canceled','unpaid','paused','incomplete')),
  plan_name             text,
  billing_interval      text not null check (billing_interval in ('day','week','month','year')),
  interval_count        integer not null default 1 check (interval_count > 0),
  unit_amount_cents     bigint not null check (unit_amount_cents >= 0),
  quantity              integer not null default 1 check (quantity >= 0),
  currency              char(3) not null,
  current_period_start  timestamptz,
  current_period_end    timestamptz,
  started_at            timestamptz,
  canceled_at           timestamptz,
  -- Normalised monthly value; only count rows whose status is active/trialing when summing MRR.
  mrr_cents bigint generated always as (
    case billing_interval
      when 'month' then (unit_amount_cents * quantity) / interval_count
      when 'year'  then (unit_amount_cents * quantity) / (12 * interval_count)
      when 'week'  then (unit_amount_cents * quantity * 52) / (12 * interval_count)
      when 'day'   then (unit_amount_cents * quantity * 365) / (12 * interval_count)
    end) stored,
  metadata              jsonb not null default '{}'::jsonb,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  unique (workspace_id, source, external_id)
);
create index if not exists revenue_subs_ws_status_idx on public.revenue_subscriptions(workspace_id, status);
create index if not exists revenue_subs_customer_idx  on public.revenue_subscriptions(customer_id);
drop trigger if exists revenue_subs_updated on public.revenue_subscriptions;
create trigger revenue_subs_updated before update on public.revenue_subscriptions
  for each row execute function public.set_updated_at();

-- Amounts are always positive; `type` says which direction. Net revenue = payments - refunds.
create table if not exists public.revenue_transactions (
  id               uuid primary key default gen_random_uuid(),
  workspace_id     uuid not null references public.workspaces(id) on delete cascade,
  integration_id   uuid references public.connected_integrations(id) on delete set null,
  customer_id      uuid references public.customers(id) on delete set null,
  subscription_id  uuid references public.revenue_subscriptions(id) on delete set null,
  source           text not null default 'stripe',
  external_id      text not null,
  type             text not null check (type in ('payment','refund')),
  status           text not null check (status in ('pending','succeeded','failed')),
  amount_cents     bigint not null check (amount_cents >= 0),
  currency         char(3) not null,
  product_name     text,
  description      text,
  occurred_at      timestamptz not null,
  metadata         jsonb not null default '{}'::jsonb,
  created_at       timestamptz not null default now(),
  unique (workspace_id, source, external_id)
);
create index if not exists revenue_tx_ws_time_idx     on public.revenue_transactions(workspace_id, occurred_at desc);
create index if not exists revenue_tx_ws_type_time_idx on public.revenue_transactions(workspace_id, type, occurred_at desc);
create index if not exists revenue_tx_customer_idx    on public.revenue_transactions(customer_id, occurred_at desc);

-- Expenses (manual entry now; accounting integrations later).
create table if not exists public.expenses (
  id            uuid primary key default gen_random_uuid(),
  workspace_id  uuid not null references public.workspaces(id) on delete cascade,
  category      text not null,
  amount_cents  bigint not null check (amount_cents >= 0),
  currency      char(3) not null,
  note          text,
  incurred_on   date not null,
  created_by    uuid references auth.users(id) on delete set null,
  created_at    timestamptz not null default now()
);
create index if not exists expenses_ws_date_idx on public.expenses(workspace_id, incurred_on desc);

create table if not exists public.customer_activity (
  id            uuid primary key default gen_random_uuid(),
  workspace_id  uuid not null references public.workspaces(id) on delete cascade,
  customer_id   uuid not null references public.customers(id) on delete cascade,
  type          text not null,                 -- 'payment','refund','subscription_started','subscription_canceled',...
  description   text,
  external_id   text,
  occurred_at   timestamptz not null,
  metadata      jsonb not null default '{}'::jsonb,
  created_at    timestamptz not null default now()
);
create index if not exists customer_activity_cust_idx on public.customer_activity(customer_id, occurred_at desc);
create index if not exists customer_activity_ws_idx   on public.customer_activity(workspace_id, occurred_at desc);
create unique index if not exists customer_activity_dedupe_idx
  on public.customer_activity(workspace_id, customer_id, type, external_id) where external_id is not null;

-- Recompute cached customer totals from the transaction records (never hand-edited).
create or replace function public.refresh_customer_rollup(p_workspace uuid, p_customer uuid default null)
returns void language sql security definer set search_path = public as $$
  with agg as (
    select t.customer_id,
           min(t.occurred_at) filter (where t.type = 'payment' and t.status = 'succeeded') as first_at,
           max(t.occurred_at) as last_at,
           coalesce(sum(case when t.type = 'payment' and t.status = 'succeeded' then t.amount_cents
                             when t.type = 'refund'  and t.status = 'succeeded' then -t.amount_cents end), 0) as spend,
           count(*) filter (where t.type = 'payment' and t.status = 'succeeded') as purchases
    from public.revenue_transactions t
    where t.workspace_id = p_workspace and t.customer_id is not null
      and (p_customer is null or t.customer_id = p_customer)
    group by t.customer_id
  ), sub as (
    select distinct on (s.customer_id) s.customer_id, s.status
    from public.revenue_subscriptions s
    where s.workspace_id = p_workspace and s.customer_id is not null
      and (p_customer is null or s.customer_id = p_customer)
    order by s.customer_id, s.updated_at desc
  )
  update public.customers c
     set first_purchase_at    = agg.first_at,
         last_activity_at     = greatest(c.last_activity_at, agg.last_at),
         lifetime_spend_cents = agg.spend,
         purchase_count       = agg.purchases,
         subscription_status  = coalesce(sub.status, c.subscription_status)
    from agg left join sub using (customer_id)
   where c.id = agg.customer_id and c.workspace_id = p_workspace;
$$;
revoke all on function public.refresh_customer_rollup(uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------- engineering
create table if not exists public.repositories (
  id              uuid primary key default gen_random_uuid(),
  workspace_id    uuid not null references public.workspaces(id) on delete cascade,
  integration_id  uuid references public.connected_integrations(id) on delete set null,
  provider        text not null default 'github',
  external_id     text not null,
  full_name       text not null,
  default_branch  text,
  html_url        text,
  created_at      timestamptz not null default now(),
  unique (workspace_id, provider, external_id)
);
create index if not exists repositories_ws_idx on public.repositories(workspace_id);

create table if not exists public.deployments (
  id               uuid primary key default gen_random_uuid(),
  workspace_id     uuid not null references public.workspaces(id) on delete cascade,
  repository_id    uuid references public.repositories(id) on delete set null,
  provider         text not null default 'github_actions',   -- later: 'vercel','render'
  external_id      text not null,                            -- e.g. workflow run id
  environment      text,
  branch           text,
  commit_sha       text,
  commit_message   text,
  triggered_by     text,
  status           text not null check (status in ('queued','in_progress','successful','failed','cancelled')),
  is_rollback      boolean not null default false,
  rollback_of      uuid references public.deployments(id) on delete set null,
  queued_at        timestamptz,
  started_at       timestamptz,
  completed_at     timestamptz,
  duration_seconds integer generated always as (
    case when started_at is not null and completed_at is not null
         then extract(epoch from (completed_at - started_at))::integer end) stored,
  failure_message  text,
  failure_details  jsonb,
  run_url          text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (workspace_id, provider, external_id)
);
create index if not exists deployments_ws_time_idx   on public.deployments(workspace_id, coalesce(started_at, queued_at) desc);
create index if not exists deployments_ws_status_idx on public.deployments(workspace_id, status);
create index if not exists deployments_repo_idx      on public.deployments(repository_id);
drop trigger if exists deployments_updated on public.deployments;
create trigger deployments_updated before update on public.deployments
  for each row execute function public.set_updated_at();

create table if not exists public.deployment_events (
  id             uuid primary key default gen_random_uuid(),
  workspace_id   uuid not null references public.workspaces(id) on delete cascade,
  deployment_id  uuid not null references public.deployments(id) on delete cascade,
  event_type     text not null,
  status         text,
  occurred_at    timestamptz not null,
  payload        jsonb not null default '{}'::jsonb
);
create index if not exists deployment_events_dep_idx on public.deployment_events(deployment_id, occurred_at);

-- ---------------------------------------------------------------- webhooks (service role only)
create table if not exists public.webhook_events (
  id            uuid primary key default gen_random_uuid(),
  workspace_id  uuid references public.workspaces(id) on delete cascade,  -- resolved after signature check
  provider      text not null,
  event_id      text not null,                -- provider's unique delivery/event id
  event_type    text not null,
  payload       jsonb not null,
  status        text not null default 'received' check (status in ('received','processed','failed','ignored')),
  attempts      integer not null default 0,
  error         text,
  received_at   timestamptz not null default now(),
  processed_at  timestamptz,
  unique (provider, event_id)                 -- insert ... on conflict do nothing = deduplication
);
create index if not exists webhook_events_status_idx on public.webhook_events(status, received_at);
create index if not exists webhook_events_ws_idx     on public.webhook_events(workspace_id, received_at desc);

-- ---------------------------------------------------------------- ORBIT's own billing (kept apart from customer revenue)
create schema if not exists billing;
create table if not exists billing.orbit_subscriptions (
  workspace_id         uuid primary key references public.workspaces(id) on delete cascade,
  stripe_customer_id   text unique,
  stripe_subscription_id text unique,
  plan                 text not null default 'free',
  status               text not null default 'active',
  current_period_end   timestamptz,
  updated_at           timestamptz not null default now()
);

-- ---------------------------------------------------------------- Row Level Security
alter table public.workspaces              enable row level security;
alter table public.workspace_members       enable row level security;
alter table public.connected_integrations  enable row level security;
alter table public.integration_secrets     enable row level security;   -- no policies on purpose
alter table public.customers               enable row level security;
alter table public.revenue_subscriptions   enable row level security;
alter table public.revenue_transactions    enable row level security;
alter table public.expenses                enable row level security;
alter table public.customer_activity       enable row level security;
alter table public.repositories            enable row level security;
alter table public.deployments             enable row level security;
alter table public.deployment_events       enable row level security;
alter table public.webhook_events          enable row level security;   -- no policies on purpose
alter table billing.orbit_subscriptions    enable row level security;

drop policy if exists ws_select on public.workspaces;
create policy ws_select on public.workspaces for select to authenticated using (public.is_workspace_member(id));
drop policy if exists ws_insert on public.workspaces;
create policy ws_insert on public.workspaces for insert to authenticated with check (owner_id = auth.uid());
drop policy if exists ws_update on public.workspaces;
create policy ws_update on public.workspaces for update to authenticated
  using (public.is_workspace_member(id, array['owner','admin'])) with check (public.is_workspace_member(id, array['owner','admin']));
drop policy if exists ws_delete on public.workspaces;
create policy ws_delete on public.workspaces for delete to authenticated using (public.is_workspace_member(id, array['owner']));

drop policy if exists wm_select on public.workspace_members;
create policy wm_select on public.workspace_members for select to authenticated using (public.is_workspace_member(workspace_id));
drop policy if exists wm_write on public.workspace_members;
create policy wm_write on public.workspace_members for all to authenticated
  using (public.is_workspace_member(workspace_id, array['owner','admin']))
  with check (public.is_workspace_member(workspace_id, array['owner','admin']));

-- Data tables: members may read; every write goes through the backend (service role bypasses RLS).
do $$
declare t text;
begin
  foreach t in array array['connected_integrations','customers','revenue_subscriptions','revenue_transactions',
                            'customer_activity','repositories','deployments','deployment_events'] loop
    execute format('drop policy if exists %I on public.%I', t || '_select', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.is_workspace_member(workspace_id))',
                   t || '_select', t);
  end loop;
end $$;

-- Expenses: members read, owners/admins/members can add manual entries from the app.
drop policy if exists expenses_select on public.expenses;
create policy expenses_select on public.expenses for select to authenticated using (public.is_workspace_member(workspace_id));
drop policy if exists expenses_write on public.expenses;
create policy expenses_write on public.expenses for all to authenticated
  using (public.is_workspace_member(workspace_id, array['owner','admin','member']))
  with check (public.is_workspace_member(workspace_id, array['owner','admin','member']));

drop policy if exists orbit_sub_select on billing.orbit_subscriptions;
create policy orbit_sub_select on billing.orbit_subscriptions for select to authenticated using (public.is_workspace_member(workspace_id));

-- Defence in depth: browser roles never touch secrets or raw webhook payloads.
revoke all on public.integration_secrets from anon, authenticated;
revoke all on public.webhook_events      from anon, authenticated;
