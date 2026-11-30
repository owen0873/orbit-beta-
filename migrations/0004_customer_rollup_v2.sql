-- ORBIT migration 0004. Requires 0001.
-- Fixes and extends the cached customer totals:
--  * spend is stored PER CURRENCY (the old single number added up different currencies)
--  * acquired_at = when the person became a customer: first successful payment or first subscription, whichever is earlier
--  * a customer with several subscriptions shows the BEST status (active beats canceled), not whichever changed last
alter table public.customers
  add column if not exists acquired_at timestamptz,
  add column if not exists spend_by_currency jsonb not null default '{}'::jsonb;
create index if not exists customers_ws_acquired_idx on public.customers(workspace_id, acquired_at);

create or replace function public.refresh_customer_rollup(p_workspace uuid, p_customer uuid default null)
returns void language sql security definer set search_path = public as $$
  with tx as (
    select t.customer_id,
           min(t.occurred_at) filter (where t.type = 'payment' and t.status = 'succeeded') as first_at,
           max(t.occurred_at) as last_at,
           count(*) filter (where t.type = 'payment' and t.status = 'succeeded') as purchases
    from public.revenue_transactions t
    where t.workspace_id = p_workspace and t.customer_id is not null and (p_customer is null or t.customer_id = p_customer)
    group by t.customer_id
  ), spend as (
    select customer_id, jsonb_object_agg(currency, net) as by_cur from (
      select t.customer_id, t.currency,
             sum(case when t.type = 'payment' and t.status = 'succeeded' then t.amount_cents
                      when t.type = 'refund' and t.status = 'succeeded' then -t.amount_cents else 0 end)::bigint as net
      from public.revenue_transactions t
      where t.workspace_id = p_workspace and t.customer_id is not null and (p_customer is null or t.customer_id = p_customer)
      group by t.customer_id, t.currency) x
    group by customer_id
  ), sub as (
    select s.customer_id,
           (array_agg(s.status order by case s.status when 'active' then 1 when 'trialing' then 2 when 'past_due' then 3
                                                       when 'unpaid' then 4 when 'paused' then 5 when 'incomplete' then 6 else 7 end))[1] as best_status,
           min(s.started_at) filter (where s.status <> 'incomplete') as first_sub
    from public.revenue_subscriptions s
    where s.workspace_id = p_workspace and s.customer_id is not null and (p_customer is null or s.customer_id = p_customer)
    group by s.customer_id
  ), act as (
    select a.customer_id, max(a.occurred_at) as last_at
    from public.customer_activity a
    where a.workspace_id = p_workspace and (p_customer is null or a.customer_id = p_customer)
    group by a.customer_id
  ), r as (
    select c.id, tx.first_at, tx.purchases, spend.by_cur, sub.best_status, sub.first_sub,
           greatest(c.last_activity_at, tx.last_at, act.last_at) as last_activity
    from public.customers c
    left join tx on tx.customer_id = c.id left join spend on spend.customer_id = c.id
    left join sub on sub.customer_id = c.id left join act on act.customer_id = c.id
    where c.workspace_id = p_workspace and (p_customer is null or c.id = p_customer)
  )
  update public.customers c set
    first_purchase_at    = r.first_at,
    purchase_count       = coalesce(r.purchases, 0),
    spend_by_currency    = coalesce(r.by_cur, '{}'::jsonb),
    -- kept for compatibility: spend in the customer's largest currency. Use spend_by_currency for anything real.
    lifetime_spend_cents = coalesce((select value::bigint from jsonb_each_text(r.by_cur) order by value::bigint desc, key limit 1), 0),
    subscription_status  = coalesce(r.best_status, c.subscription_status),
    acquired_at          = least(r.first_at, r.first_sub),
    last_activity_at     = r.last_activity
  from r where c.id = r.id;
$$;
revoke all on function public.refresh_customer_rollup(uuid, uuid) from public, anon, authenticated;

-- Recompute for data that already exists.
select public.refresh_customer_rollup(id, null) from public.workspaces;
