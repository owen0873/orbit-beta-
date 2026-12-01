-- ORBIT migration 0005: "direct mode". The website talks straight to Supabase; no separate backend needed.
-- Requires 0001-0004. Safe to re-run. Every function runs as the signed-in user, so row-level security
-- (members only) still applies on top of the explicit membership checks below.

-- ============================================================ helpers
create or replace function public.orbit_today() returns date
language sql stable as $$ select (now() at time zone 'UTC')::date $$;

create or replace function public.orbit_ts(d date) returns timestamptz
language sql stable as $$ select d::timestamp at time zone 'UTC' $$;

create or replace function public.orbit_add_months(d date, n int) returns date
language sql immutable as $$ select (date_trunc('month', d::timestamp) + make_interval(months => n))::date $$;

create or replace function public.orbit_pct(cur numeric, prev numeric) returns numeric
language sql immutable as $$
  select case when cur is null or prev is null or prev = 0 then null else round((cur - prev) / abs(prev) * 100, 2) end $$;

-- Is the caller a member of the workspace (optionally with one of `p_roles`)? Returns is_demo.
create or replace function public.orbit_require(p_ws uuid, p_roles text[] default null)
returns boolean language plpgsql stable security definer set search_path = public as $$
declare v_role text; v_demo boolean;
begin
  select m.role, w.is_demo into v_role, v_demo
    from workspace_members m join workspaces w on w.id = m.workspace_id
   where m.workspace_id = p_ws and m.user_id = auth.uid();
  if not found then raise exception 'Workspace not found' using errcode = 'OR404'; end if;
  if p_roles is not null and not (v_role = any(p_roles)) then
    raise exception 'You don''t have permission to do that.' using errcode = 'OR403';
  end if;
  return v_demo;
end $$;

-- Date range: defaults to the last 30 days, inclusive of both ends (UTC).
create or replace function public.orbit_range(p_from date, p_to date, out s date, out e date)
language plpgsql stable as $$
begin
  e := coalesce(p_to, public.orbit_today());
  s := coalesce(p_from, e - 29);
  if s > e then raise exception '''from'' must not be after ''to''' using errcode = 'OR422'; end if;
  if e - s + 1 > 1096 then raise exception 'Date range too long (maximum 1096 days)' using errcode = 'OR422'; end if;
  if e > public.orbit_today() + 366 then raise exception '''to'' is too far in the future' using errcode = 'OR422'; end if;
end $$;

create or replace function public.orbit_comparison(p_s date, p_e date, p_kind text, out ps date, out pe date)
language plpgsql immutable as $$
begin
  if p_kind is null or p_kind = 'none' then ps := null; pe := null;
  elsif p_kind = 'previous_year' then ps := (p_s - interval '1 year')::date; pe := (p_e - interval '1 year')::date;
  elsif p_kind = 'previous_period' then pe := p_s - 1; ps := pe - (p_e - p_s);
  else raise exception 'Invalid compare value' using errcode = 'OR422';
  end if;
end $$;

create or replace function public.orbit_interval(p_interval text, p_s date, p_e date) returns text
language plpgsql immutable as $$
begin
  if p_interval is null or p_interval = '' then
    return case when p_e - p_s + 1 <= 31 then 'day' when p_e - p_s + 1 <= 180 then 'week' else 'month' end;
  end if;
  if p_interval not in ('day', 'week', 'month') then raise exception 'Invalid interval' using errcode = 'OR422'; end if;
  return p_interval;
end $$;

-- When a subscription really ended (falls back to period end when Stripe gave no cancel date).
create or replace function public.orbit_sub_end(s public.revenue_subscriptions) returns timestamptz
language sql immutable as $$
  select coalesce(s.canceled_at, case when s.status = 'canceled' then coalesce(s.current_period_end, s.updated_at) end) $$;

create or replace function public.orbit_live_at(s public.revenue_subscriptions, ts timestamptz) returns boolean
language sql immutable as $$
  select s.status <> 'incomplete' and s.started_at is not null and s.started_at < ts
         and (public.orbit_sub_end(s) is null or public.orbit_sub_end(s) >= ts) $$;

-- Transactions of one currency in [lo, hi), optionally narrowed by source / product ('Other' = no product).
create or replace function public.orbit_tx(p_ws uuid, p_cur text, p_lo timestamptz, p_hi timestamptz, p_source text, p_product text)
returns setof public.revenue_transactions language sql stable as $$
  select t.* from public.revenue_transactions t
   where t.workspace_id = p_ws and t.currency = p_cur and t.occurred_at >= p_lo and t.occurred_at < p_hi
     and (p_source is null or t.source = p_source)
     and (p_product is null or case when p_product = 'Other' then t.product_name is null else t.product_name = p_product end) $$;

create or replace function public.orbit_like(q text) returns text
language sql immutable as $$ select '%' || replace(replace(replace(q, '!', '!!'), '%', '!%'), '_', '!_') || '%' $$;

-- ============================================================ currencies & status
create or replace function public.orbit_currencies(p_ws uuid) returns jsonb
language sql stable as $$
  select coalesce(jsonb_agg(jsonb_build_object('currency', currency, 'net_revenue_cents', net) order by net desc, currency), '[]'::jsonb)
  from (select currency::text as currency, coalesce(sum(net), 0)::bigint as net from (
          select currency, case when type = 'payment' and status = 'succeeded' then amount_cents
                                when type = 'refund' and status = 'succeeded' then -amount_cents else 0 end as net
            from public.revenue_transactions where workspace_id = p_ws
          union all select currency, 0 from public.expenses where workspace_id = p_ws
          union all select currency, 0 from public.revenue_subscriptions where workspace_id = p_ws) t
        group by currency) q $$;

create or replace function public.orbit_resolve_currency(p_ws uuid, p_req text) returns text
language plpgsql stable as $$
declare v text;
begin
  if p_req is not null and p_req <> '' then return lower(p_req); end if;
  select c->>'currency' into v from jsonb_array_elements(public.orbit_currencies(p_ws)) c limit 1;
  return coalesce(v, 'usd');
end $$;

create or replace function public.orbit_data_status(p_ws uuid) returns jsonb
language sql stable as $$
  select jsonb_build_object(
    'stripe_connected', (select count(*) from public.connected_integrations where workspace_id = p_ws and provider = 'stripe' and status = 'connected') > 0,
    'has_transactions', exists(select 1 from public.revenue_transactions where workspace_id = p_ws),
    'last_synced_at', (select max(last_synced_at) from public.connected_integrations where workspace_id = p_ws and provider = 'stripe' and status = 'connected')) $$;

-- ============================================================ revenue totals / summary
create or replace function public.orbit_totals(p_ws uuid, p_cur text, p_start date, p_end date, p_source text, p_product text, p_with_exp boolean)
returns jsonb language plpgsql stable as $$
declare r record; v_exp bigint; v_profit bigint; v_net bigint;
begin
  select coalesce(sum(amount_cents) filter (where type = 'payment' and status = 'succeeded'), 0)::bigint as gross,
         coalesce(sum(amount_cents) filter (where type = 'refund' and status = 'succeeded'), 0)::bigint as refunds,
         count(*) filter (where type = 'payment' and status = 'succeeded') as payments,
         count(*) filter (where type = 'refund' and status = 'succeeded') as refund_count,
         count(distinct customer_id) filter (where type = 'payment' and status = 'succeeded' and customer_id is not null) as paying,
         (coalesce(sum(amount_cents) filter (where type = 'payment' and status = 'succeeded' and customer_id is not null), 0)
          - coalesce(sum(amount_cents) filter (where type = 'refund' and status = 'succeeded' and customer_id is not null), 0))::bigint as customer_net
    into r from public.orbit_tx(p_ws, p_cur, public.orbit_ts(p_start), public.orbit_ts(p_end + 1), p_source, p_product);
  v_net := r.gross - r.refunds;
  if p_with_exp then
    select coalesce(sum(amount_cents), 0)::bigint into v_exp from public.expenses
     where workspace_id = p_ws and currency = p_cur and incurred_on >= p_start and incurred_on <= p_end;
    v_profit := v_net - v_exp;
  end if;
  return jsonb_build_object('gross_revenue', r.gross, 'refunds', r.refunds, 'net_revenue', v_net, 'payments', r.payments,
    'refund_count', r.refund_count, 'paying_customers', r.paying,
    'avg_revenue_per_customer', case when r.paying > 0 then round(r.customer_net::numeric / r.paying) end,
    'expenses', v_exp, 'net_profit', v_profit);
end $$;

create or replace function public.orbit_mrr_now(p_ws uuid, p_cur text) returns jsonb
language sql stable as $$
  select jsonb_build_object(
    'mrr_cents', a, 'arr_cents', a * 12, 'trialing_mrr_cents', t, 'past_due_mrr_cents', pd,
    'active_subscriptions', n, 'includes_unpriceable_subscriptions', u, 'as_of', now())
  from (select coalesce(sum(mrr_cents) filter (where status = 'active'), 0)::bigint as a,
               coalesce(sum(mrr_cents) filter (where status = 'trialing'), 0)::bigint as t,
               coalesce(sum(mrr_cents) filter (where status in ('past_due', 'unpaid')), 0)::bigint as pd,
               count(*) filter (where status = 'active') as n,
               coalesce(bool_or(metadata->>'mrr_is_estimate' = 'false') filter (where status in ('active', 'trialing', 'past_due', 'unpaid')), false) as u
          from public.revenue_subscriptions where workspace_id = p_ws and currency = p_cur) x $$;

create or replace function public.api_revenue_status(p_ws uuid, p_currency text default null) returns jsonb
language plpgsql stable as $$
declare v_demo boolean := public.orbit_require(p_ws);
begin
  return jsonb_build_object('currency', public.orbit_resolve_currency(p_ws, p_currency),
    'available_currencies', public.orbit_currencies(p_ws), 'data_status', public.orbit_data_status(p_ws), 'is_demo', v_demo);
end $$;

create or replace function public.api_revenue_summary(p_ws uuid, p_from date default null, p_to date default null,
  p_compare text default 'previous_period', p_currency text default null, p_source text default null, p_product text default null)
returns jsonb language plpgsql stable as $$
declare v_demo boolean := public.orbit_require(p_ws); v_s date; v_e date; v_ps date; v_pe date;
  v_cur text; v_src text := nullif(p_source, ''); v_prod text := nullif(p_product, ''); v_filtered boolean;
  v_now jsonb; v_prev jsonb; v_change jsonb; v_cmp jsonb;
begin
  select s, e into v_s, v_e from public.orbit_range(p_from, p_to);
  select ps, pe into v_ps, v_pe from public.orbit_comparison(v_s, v_e, coalesce(p_compare, 'previous_period'));
  v_cur := public.orbit_resolve_currency(p_ws, p_currency);
  v_filtered := v_src is not null or v_prod is not null;
  v_now := public.orbit_totals(p_ws, v_cur, v_s, v_e, v_src, v_prod, not v_filtered);
  if v_ps is not null then
    v_prev := public.orbit_totals(p_ws, v_cur, v_ps, v_pe, v_src, v_prod, not v_filtered);
    v_cmp := jsonb_build_object('kind', coalesce(p_compare, 'previous_period'), 'start', v_ps, 'end', v_pe);
    v_change := jsonb_build_object(
      'gross_revenue', public.orbit_pct((v_now->>'gross_revenue')::numeric, (v_prev->>'gross_revenue')::numeric),
      'net_revenue', public.orbit_pct((v_now->>'net_revenue')::numeric, (v_prev->>'net_revenue')::numeric),
      'expenses', public.orbit_pct((v_now->>'expenses')::numeric, (v_prev->>'expenses')::numeric),
      'net_profit', public.orbit_pct((v_now->>'net_profit')::numeric, (v_prev->>'net_profit')::numeric),
      'paying_customers', public.orbit_pct((v_now->>'paying_customers')::numeric, (v_prev->>'paying_customers')::numeric));
  end if;
  return jsonb_build_object('range', jsonb_build_object('start', v_s, 'end', v_e), 'comparison', v_cmp, 'filtered', v_filtered,
    'current', v_now, 'previous', v_prev, 'change', v_change, 'currency', v_cur,
    'available_currencies', public.orbit_currencies(p_ws), 'mrr', public.orbit_mrr_now(p_ws, v_cur),
    'data_status', public.orbit_data_status(p_ws), 'is_demo', v_demo);
end $$;

-- ============================================================ time series & breakdown
create or replace function public.api_revenue_timeseries(p_ws uuid, p_from date default null, p_to date default null,
  p_interval text default null, p_currency text default null, p_source text default null, p_product text default null)
returns jsonb language plpgsql stable as $$
declare v_demo boolean := public.orbit_require(p_ws); v_s date; v_e date; v_int text; v_cur text; v_filtered boolean;
  v_src text := nullif(p_source, ''); v_prod text := nullif(p_product, ''); v_pts jsonb;
begin
  select s, e into v_s, v_e from public.orbit_range(p_from, p_to);
  v_int := public.orbit_interval(p_interval, v_s, v_e);
  v_cur := public.orbit_resolve_currency(p_ws, p_currency);
  v_filtered := v_src is not null or v_prod is not null;
  with b as (
    select g::date as s from generate_series(date_trunc(v_int, v_s::timestamp), v_e::timestamp, ('1 ' || v_int)::interval) g),
  tx as (
    select date_trunc(v_int, occurred_at at time zone 'UTC')::date as s,
           sum(amount_cents) filter (where type = 'payment' and status = 'succeeded') as gross,
           sum(amount_cents) filter (where type = 'refund' and status = 'succeeded') as refunds,
           count(*) filter (where type = 'payment' and status = 'succeeded') as payments
      from public.orbit_tx(p_ws, v_cur, public.orbit_ts(v_s), public.orbit_ts(v_e + 1), v_src, v_prod) group by 1),
  ex as (
    select date_trunc(v_int, incurred_on::timestamp)::date as s, sum(amount_cents) as e
      from public.expenses where workspace_id = p_ws and currency = v_cur and incurred_on >= v_s and incurred_on <= v_e group by 1),
  p as (
    select b.s, coalesce(tx.gross, 0)::bigint as gross, coalesce(tx.refunds, 0)::bigint as refunds, coalesce(tx.payments, 0) as payments,
           coalesce(ex.e, 0)::bigint as exp
      from b left join tx on tx.s = b.s left join ex on ex.s = b.s),
  q as (select p.*, p.gross - p.refunds as net, lag(p.gross - p.refunds) over (order by p.s) as prev_net from p)
  select coalesce(jsonb_agg(jsonb_build_object('period_start', q.s, 'gross_revenue', q.gross, 'refunds', q.refunds, 'net_revenue', q.net,
      'payments', q.payments, 'expenses', case when v_filtered then null else q.exp end,
      'net_profit', case when v_filtered then null else q.net - q.exp end,
      'growth_pct', public.orbit_pct(q.net, q.prev_net)) order by q.s), '[]'::jsonb) into v_pts from q;
  return jsonb_build_object('currency', v_cur, 'interval', v_int, 'range', jsonb_build_object('start', v_s, 'end', v_e),
    'filtered', v_filtered, 'points', v_pts, 'is_demo', v_demo);
end $$;

create or replace function public.api_revenue_breakdown(p_ws uuid, p_by text default 'product', p_limit int default 10,
  p_from date default null, p_to date default null, p_currency text default null, p_source text default null, p_product text default null)
returns jsonb language plpgsql stable as $$
declare v_demo boolean := public.orbit_require(p_ws); v_s date; v_e date; v_cur text; v_rows jsonb; v_total bigint;
  v_src text := nullif(p_source, ''); v_prod text := nullif(p_product, ''); v_lim int := least(greatest(coalesce(p_limit, 10), 2), 50);
begin
  if p_by not in ('product', 'source', 'type') then raise exception 'Invalid breakdown' using errcode = 'OR422'; end if;
  select s, e into v_s, v_e from public.orbit_range(p_from, p_to);
  v_cur := public.orbit_resolve_currency(p_ws, p_currency);
  with g as (
    select case p_by when 'product' then coalesce(product_name, 'Other') when 'source' then source
                     else case when subscription_id is not null then 'Subscriptions' else 'One-time' end end as label,
           coalesce(sum(amount_cents) filter (where type = 'payment' and status = 'succeeded'), 0)::bigint as gross,
           coalesce(sum(amount_cents) filter (where type = 'refund' and status = 'succeeded'), 0)::bigint as refunds,
           count(*) filter (where type = 'payment' and status = 'succeeded') as payments
      from public.orbit_tx(p_ws, v_cur, public.orbit_ts(v_s), public.orbit_ts(v_e + 1), v_src, v_prod) group by 1),
  f as (select label, gross, refunds, gross - refunds as net, payments from g where gross <> 0 or refunds <> 0),
  r as (select f.*, row_number() over (order by net desc, label) as rn, count(*) over () as n from f),
  u as (
    select label, gross, refunds, net, payments, rn::bigint as ord from r where n <= v_lim or rn < v_lim
    union all
    select 'Everything else (' || count(*) || ')', sum(gross)::bigint, sum(refunds)::bigint, sum(net)::bigint, sum(payments), 1000000::bigint
      from r where n > v_lim and rn >= v_lim having count(*) > 0),
  t as (select sum(net) as total from u)
  select coalesce(jsonb_agg(jsonb_build_object('label', u.label, 'gross_revenue', u.gross, 'refunds', u.refunds, 'net_revenue', u.net,
           'payments', u.payments, 'share_pct', case when t.total > 0 then round(u.net::numeric / t.total * 100, 2) end) order by u.ord), '[]'::jsonb),
         coalesce(max(t.total), 0)::bigint
    into v_rows, v_total from u, t;
  return jsonb_build_object('currency', v_cur, 'by', p_by, 'range', jsonb_build_object('start', v_s, 'end', v_e),
    'rows', v_rows, 'total_net_revenue', v_total, 'is_demo', v_demo);
end $$;

-- ============================================================ MRR history & forecast
create or replace function public.api_mrr_history(p_ws uuid, p_months int default 12, p_currency text default null)
returns jsonb language plpgsql stable as $$
declare v_demo boolean := public.orbit_require(p_ws); v_cur text; v_first date; v_end date := public.orbit_today(); v_pts jsonb;
begin
  v_cur := public.orbit_resolve_currency(p_ws, p_currency);
  v_first := public.orbit_add_months(date_trunc('month', v_end::timestamp)::date, -(least(greatest(coalesce(p_months, 12), 1), 36) - 1));
  with m as (select g::date as ms, (g + interval '1 month')::date as me
               from generate_series(v_first::timestamp, date_trunc('month', v_end::timestamp), interval '1 month') g)
  select coalesce(jsonb_agg(jsonb_build_object('month', q.ms, 'mrr_cents', q.mrr, 'new_mrr_cents', q.new_mrr, 'churned_mrr_cents', q.churned,
           'net_new_mrr_cents', q.new_mrr - q.churned) order by q.ms), '[]'::jsonb) into v_pts
  from (select m.ms,
          coalesce(sum(x.mrr_cents) filter (where x.started_at < public.orbit_ts(m.me) and (public.orbit_sub_end(x) is null or public.orbit_sub_end(x) >= public.orbit_ts(m.me))), 0)::bigint as mrr,
          coalesce(sum(x.mrr_cents) filter (where x.started_at >= public.orbit_ts(m.ms) and x.started_at < public.orbit_ts(m.me)), 0)::bigint as new_mrr,
          coalesce(sum(x.mrr_cents) filter (where public.orbit_sub_end(x) >= public.orbit_ts(m.ms) and public.orbit_sub_end(x) < public.orbit_ts(m.me)), 0)::bigint as churned
        from m left join public.revenue_subscriptions x
          on x.workspace_id = p_ws and x.currency = v_cur and x.status <> 'incomplete' and x.started_at is not null
        group by m.ms) q;
  return jsonb_build_object('currency', v_cur, 'estimated', true, 'is_demo', v_demo, 'points', v_pts,
    'basis', 'Estimated from subscription start and end dates. Upgrades, downgrades, pauses and failed payments are not reflected.');
end $$;

create or replace function public.api_revenue_forecast(p_ws uuid, p_months int default 3, p_currency text default null)
returns jsonb language plpgsql stable as $$
declare v_demo boolean := public.orbit_require(p_ws); v_cur text; v_this date := date_trunc('month', public.orbit_today()::timestamp)::date;
  v_first date; v_hist jsonb; v_vals numeric[]; v_n int; v_h int := least(greatest(coalesce(p_months, 3), 1), 12);
  v_mean_x numeric; v_mean_y numeric; v_sxx numeric; v_slope numeric; v_icpt numeric; v_sse numeric := 0; v_sigma numeric := 0;
  v_fc jsonb := '[]'::jsonb; k int; x0 numeric; yh numeric; se numeric; i int;
  v_base jsonb;
begin
  v_cur := public.orbit_resolve_currency(p_ws, p_currency);
  v_first := public.orbit_add_months(v_this, -24);
  with got as (
    select date_trunc('month', occurred_at at time zone 'UTC')::date as m,
           sum(case when type = 'payment' and status = 'succeeded' then amount_cents when type = 'refund' and status = 'succeeded' then -amount_cents else 0 end)::bigint as net
      from public.revenue_transactions where workspace_id = p_ws and currency = v_cur
       and occurred_at >= public.orbit_ts(v_first) and occurred_at < public.orbit_ts(v_this) group by 1),
  ms as (select g::date as m from generate_series(v_first::timestamp, (v_this - interval '1 month'), interval '1 month') g),
  h as (select ms.m, coalesce(got.net, 0)::bigint as net from ms left join got on got.m = ms.m
         where ms.m >= (select min(m) from got))
  select coalesce(jsonb_agg(jsonb_build_object('month', m, 'net_revenue_cents', net) order by m), '[]'::jsonb),
         coalesce(array_agg(net::numeric order by m), '{}')
    into v_hist, v_vals from h;
  v_n := coalesce(array_length(v_vals, 1), 0);
  v_base := jsonb_build_object('currency', v_cur, 'history', v_hist, 'based_on_months', v_n,
    'method', 'Straight-line trend through monthly net revenue; range is an approximate 80% interval.', 'is_demo', v_demo);
  if v_n < 3 then
    return v_base || jsonb_build_object('forecast', '[]'::jsonb, 'trend_per_month_cents', null, 'available', false,
      'reason', 'Needs at least 3 complete months of revenue; there are ' || v_n || '.');
  end if;
  v_mean_x := (v_n - 1) / 2.0;
  select avg(y) into v_mean_y from unnest(v_vals) y;
  select sum(power((i2 - 1) - v_mean_x, 2)) into v_sxx from generate_series(1, v_n) i2;
  select sum(((i2 - 1) - v_mean_x) * (v_vals[i2] - v_mean_y)) / v_sxx into v_slope from generate_series(1, v_n) i2;
  v_icpt := v_mean_y - v_slope * v_mean_x;
  for i in 1..v_n loop v_sse := v_sse + power(v_vals[i] - (v_icpt + v_slope * (i - 1)), 2); end loop;
  if v_n > 2 then v_sigma := sqrt(v_sse / (v_n - 2)); end if;
  for k in 1..v_h loop
    x0 := v_n - 1 + k; yh := v_icpt + v_slope * x0;
    se := v_sigma * sqrt(1 + 1.0 / v_n + power(x0 - v_mean_x, 2) / v_sxx);
    v_fc := v_fc || jsonb_build_object('month', public.orbit_add_months(v_this, k - 1), 'value_cents', round(greatest(0, yh)),
      'low_cents', round(greatest(0, yh - 1.2816 * se)), 'high_cents', round(greatest(0, yh + 1.2816 * se)));
  end loop;
  return v_base || jsonb_build_object('forecast', v_fc, 'trend_per_month_cents', round(v_slope), 'available', true, 'reason', null);
end $$;

-- ============================================================ transactions
create or replace function public.orbit_list_tx(p_ws uuid, p_from date, p_to date, p_type text, p_status text, p_currency text,
  p_source text, p_product text, p_customer uuid, p_q text, p_limit int, p_cursor text)
returns jsonb language plpgsql stable as $$
declare v_lim int := least(greatest(coalesce(p_limit, 50), 1), 100); v_lo timestamptz; v_hi timestamptz;
  v_c_ts timestamptz; v_c_id uuid; v_items jsonb; v_more boolean; v_last jsonb; v_q text := nullif(btrim(coalesce(p_q, '')), '');
  v_s date; v_e date;
begin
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
  with rows as (
    select t.id, t.external_id, t.type, t.status, t.amount_cents, t.currency, t.occurred_at, t.source, t.product_name, t.description,
           c.id as cid, c.name as cname, c.email as cemail
      from public.revenue_transactions t left join public.customers c on c.id = t.customer_id
     where t.workspace_id = p_ws
       and (v_lo is null or (t.occurred_at >= v_lo and t.occurred_at < v_hi))
       and (nullif(p_type, '') is null or t.type = p_type)
       and (nullif(p_status, '') is null or t.status = p_status)
       and (nullif(p_currency, '') is null or t.currency = lower(p_currency))
       and (nullif(p_source, '') is null or t.source = p_source)
       and (nullif(p_product, '') is null or case when p_product = 'Other' then t.product_name is null else t.product_name = p_product end)
       and (p_customer is null or t.customer_id = p_customer)
       and (v_q is null or c.name ilike public.orbit_like(v_q) escape '!' or c.email ilike public.orbit_like(v_q) escape '!'
            or t.external_id ilike public.orbit_like(v_q) escape '!' or t.product_name ilike public.orbit_like(v_q) escape '!'
            or t.description ilike public.orbit_like(v_q) escape '!')
       and (v_c_ts is null or (t.occurred_at, t.id) < (v_c_ts, v_c_id))
     order by t.occurred_at desc, t.id desc limit v_lim + 1),
  numbered as (select rows.*, row_number() over (order by occurred_at desc, id desc) as rn from rows)
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'external_id', external_id, 'type', type, 'status', status,
           'amount_cents', amount_cents, 'currency', currency, 'occurred_at', occurred_at, 'source', source, 'product_name', product_name,
           'description', description, 'customer', case when cid is not null then jsonb_build_object('id', cid, 'name', cname, 'email', cemail) end)
           order by rn) filter (where rn <= v_lim), '[]'::jsonb),
         count(*) > v_lim,
         (array_agg(jsonb_build_object('t', occurred_at, 'i', id) order by rn) filter (where rn = v_lim))[1]
    into v_items, v_more, v_last from numbered;
  return jsonb_build_object('items', v_items,
    'next_cursor', case when v_more then (v_last->>'t') || '|' || (v_last->>'i') end);
end $$;

create or replace function public.api_transactions(p_ws uuid, p_from date default null, p_to date default null, p_type text default null,
  p_status text default null, p_currency text default null, p_source text default null, p_product text default null,
  p_customer_id uuid default null, p_q text default null, p_limit int default 50, p_cursor text default null)
returns jsonb language plpgsql stable as $$
begin
  perform public.orbit_require(p_ws);
  return public.orbit_list_tx(p_ws, p_from, p_to, p_type, p_status, p_currency, p_source, p_product, p_customer_id, p_q, p_limit, p_cursor);
end $$;

create or replace function public.api_transaction(p_ws uuid, p_id uuid) returns jsonb
language plpgsql stable as $$
declare r record;
begin
  perform public.orbit_require(p_ws);
  select t.*, c.id as cid, c.name as cname, c.email as cemail, s.plan_name, s.external_id as sub_ext into r
    from public.revenue_transactions t left join public.customers c on c.id = t.customer_id
    left join public.revenue_subscriptions s on s.id = t.subscription_id
   where t.workspace_id = p_ws and t.id = p_id;
  if not found then raise exception 'Transaction not found' using errcode = 'OR404'; end if;
  return jsonb_build_object('id', r.id, 'external_id', r.external_id, 'type', r.type, 'status', r.status, 'amount_cents', r.amount_cents,
    'currency', r.currency, 'occurred_at', r.occurred_at, 'source', r.source, 'product_name', r.product_name, 'description', r.description,
    'customer', case when r.cid is not null then jsonb_build_object('id', r.cid, 'name', r.cname, 'email', r.cemail) end,
    'metadata', coalesce(r.metadata, '{}'::jsonb) - 'last_event_created', 'plan_name', r.plan_name, 'subscription_external_id', r.sub_ext);
end $$;

-- ============================================================ expenses
create or replace function public.api_expenses(p_ws uuid, p_from date default null, p_to date default null,
  p_category text default null, p_limit int default 100) returns jsonb
language plpgsql stable as $$
declare v_out jsonb;
begin
  perform public.orbit_require(p_ws);
  select coalesce(jsonb_agg(to_jsonb(x) order by x.incurred_on desc, x.created_at desc), '[]'::jsonb) into v_out from (
    select id, category, amount_cents, currency::text as currency, note, incurred_on, created_at from public.expenses
     where workspace_id = p_ws
       and (p_from is null and p_to is null or (incurred_on >= coalesce(p_from, date '1970-01-01') and incurred_on <= coalesce(p_to, public.orbit_today())))
       and (nullif(p_category, '') is null or category = p_category)
     order by incurred_on desc, created_at desc limit least(greatest(coalesce(p_limit, 100), 1), 500)) x;
  return v_out;
end $$;

create or replace function public.api_add_expense(p_ws uuid, p_category text, p_amount_cents bigint, p_currency text,
  p_incurred_on date, p_note text default null) returns jsonb
language plpgsql security invoker as $$
declare v_demo boolean := public.orbit_require(p_ws, array['owner', 'admin', 'member']); r record;
  v_cat text := btrim(coalesce(p_category, '')); v_cur text := lower(btrim(coalesce(p_currency, '')));
begin
  if v_demo then raise exception 'Demo workspaces can''t be edited' using errcode = 'OR409'; end if;
  if length(v_cat) < 1 or length(v_cat) > 60 then raise exception 'Category must be 1-60 characters' using errcode = 'OR422'; end if;
  if v_cur !~ '^[a-z]{3}$' then raise exception 'Currency must be a 3-letter code' using errcode = 'OR422'; end if;
  if p_amount_cents is null or p_amount_cents < 1 or p_amount_cents > 1000000000000 then
    raise exception 'amount_cents must be between 1 and 1,000,000,000,000' using errcode = 'OR422'; end if;
  if p_incurred_on is null or p_incurred_on > public.orbit_today() + 1 then raise exception 'The date can''t be in the future' using errcode = 'OR422'; end if;
  if length(coalesce(p_note, '')) > 200 then raise exception 'Note is too long (200 characters max)' using errcode = 'OR422'; end if;
  insert into public.expenses(workspace_id, category, amount_cents, currency, note, incurred_on, created_by)
  values (p_ws, v_cat, p_amount_cents, v_cur, nullif(btrim(coalesce(p_note, '')), ''), p_incurred_on, auth.uid())
  returning id, category, amount_cents, currency::text as currency, note, incurred_on, created_at into r;
  return to_jsonb(r);
end $$;

create or replace function public.api_delete_expense(p_ws uuid, p_id uuid) returns void
language plpgsql as $$
declare v_demo boolean := public.orbit_require(p_ws, array['owner', 'admin', 'member']); n int;
begin
  if v_demo then raise exception 'Demo workspaces can''t be edited' using errcode = 'OR409'; end if;
  delete from public.expenses where workspace_id = p_ws and id = p_id;
  get diagnostics n = row_count;
  if n = 0 then raise exception 'Expense not found' using errcode = 'OR404'; end if;
end $$;

-- ============================================================ workspaces
create or replace function public.api_list_workspaces() returns jsonb
language sql stable as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', w.id, 'name', w.name, 'is_demo', w.is_demo, 'created_at', w.created_at, 'role', m.role)
                            order by w.created_at), '[]'::jsonb)
  from public.workspace_members m join public.workspaces w on w.id = m.workspace_id where m.user_id = auth.uid() $$;

-- SECURITY DEFINER on purpose: the owner-membership row is added by a trigger, which the caller's own row-level
-- security can't see yet while the insert is still running. Identity comes from auth.uid(), never from an argument.
create or replace function public.api_create_workspace(p_name text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_name text := btrim(coalesce(p_name, '')); r record;
begin
  if auth.uid() is null then raise exception 'Not signed in' using errcode = 'OR401'; end if;
  if length(v_name) < 1 or length(v_name) > 120 then raise exception 'Workspace name must be 1-120 characters' using errcode = 'OR422'; end if;
  if (select count(*) from public.workspaces where owner_id = auth.uid()) >= 20 then
    raise exception 'Workspace limit reached' using errcode = 'OR409'; end if;
  insert into public.workspaces(name, owner_id) values (v_name, auth.uid()) returning id, name, is_demo, created_at into r;
  return jsonb_build_object('id', r.id, 'name', r.name, 'is_demo', r.is_demo, 'created_at', r.created_at, 'role', 'owner');
end $$;

create or replace function public.api_workspace(p_ws uuid) returns jsonb
language plpgsql stable as $$
declare v_demo boolean := public.orbit_require(p_ws); r record;
begin
  select w.id, w.name, w.is_demo, w.created_at, m.role into r from public.workspaces w
    join public.workspace_members m on m.workspace_id = w.id and m.user_id = auth.uid() where w.id = p_ws;
  return jsonb_build_object('id', r.id, 'name', r.name, 'is_demo', r.is_demo, 'created_at', r.created_at, 'role', r.role);
end $$;

-- ============================================================ integrations (read-only here; connecting Stripe needs a server)
create or replace function public.api_integrations(p_ws uuid) returns jsonb
language plpgsql stable as $$
declare v_out jsonb;
begin
  perform public.orbit_require(p_ws);
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'provider', provider, 'status', status, 'display_name', display_name,
    'external_account_id', external_account_id, 'last_synced_at', last_synced_at, 'last_error', last_error) order by created_at), '[]'::jsonb)
    into v_out from public.connected_integrations where workspace_id = p_ws and status <> 'disconnected';
  return v_out;
end $$;

create or replace function public.api_sync_runs(p_ws uuid, p_integration uuid) returns jsonb
language plpgsql stable as $$
declare v_out jsonb;
begin
  perform public.orbit_require(p_ws);
  select coalesce(jsonb_agg(to_jsonb(x) order by x.started_at desc), '[]'::jsonb) into v_out from (
    select id, kind, status, started_at, finished_at, stats, error from public.sync_runs
     where integration_id = p_integration and workspace_id = p_ws order by started_at desc limit 20) x;
  return v_out;
end $$;

create or replace function public.api_disconnect_integration(p_ws uuid, p_id uuid, p_delete_data boolean default false) returns void
language plpgsql security definer set search_path = public as $$
declare v_demo boolean := public.orbit_require(p_ws, array['owner', 'admin']);
begin
  perform 1 from connected_integrations where id = p_id and workspace_id = p_ws;
  if not found then raise exception 'Integration not found' using errcode = 'OR404'; end if;
  update connected_integrations set status = 'disconnected' where id = p_id;
  if p_delete_data then
    delete from revenue_transactions where workspace_id = p_ws and integration_id = p_id;
    delete from revenue_subscriptions where workspace_id = p_ws and integration_id = p_id;
    delete from customers where workspace_id = p_ws and integration_id = p_id;
  end if;
end $$;

-- ============================================================ customers
create or replace function public.orbit_churn_counts(p_ws uuid, p_lo timestamptz, p_hi timestamptz, out at_start bigint, out churned bigint)
language sql stable as $$
  with start_subs as (select distinct s.customer_id from public.revenue_subscriptions s
                       where s.workspace_id = p_ws and s.customer_id is not null and public.orbit_live_at(s, p_lo)),
       end_live as (select distinct s.customer_id from public.revenue_subscriptions s
                     where s.workspace_id = p_ws and s.customer_id is not null and public.orbit_live_at(s, p_hi))
  select (select count(*) from start_subs), (select count(*) from start_subs where customer_id not in (select customer_id from end_live)) $$;

create or replace function public.orbit_customer_totals(p_ws uuid, p_cur text, p_s date, p_e date) returns jsonb
language plpgsql stable as $$
declare lo timestamptz := public.orbit_ts(p_s); hi timestamptz := public.orbit_ts(p_e + 1);
  c record; a record; k record; v_lapsed bigint; v_start bigint; v_churned bigint; v_money jsonb;
  v_ps date; v_pe date;
begin
  select count(*) filter (where acquired_at < hi) as total, count(*) filter (where acquired_at >= lo and acquired_at < hi) as new
    into c from public.customers where workspace_id = p_ws;
  with paid as (select distinct customer_id from public.revenue_transactions
                 where workspace_id = p_ws and type = 'payment' and status = 'succeeded' and customer_id is not null
                   and occurred_at >= lo and occurred_at < hi),
       live as (select distinct s.customer_id from public.revenue_subscriptions s
                 where s.workspace_id = p_ws and s.customer_id is not null and s.status <> 'incomplete'
                   and s.started_at < hi and (public.orbit_sub_end(s) is null or public.orbit_sub_end(s) >= lo))
  select (select count(*) from (select customer_id from paid union select customer_id from live) u) as active,
         (select count(*) from paid) as paying,
         (select count(*) from paid x join public.customers cc on cc.id = x.customer_id where cc.acquired_at < lo) as returning
    into a;
  select at_start, churned into v_start, v_churned from public.orbit_churn_counts(p_ws, lo, hi);
  select ps, pe into v_ps, v_pe from public.orbit_comparison(p_s, p_e, 'previous_period');
  with prev as (select distinct customer_id from public.revenue_transactions where workspace_id = p_ws and type = 'payment'
                  and status = 'succeeded' and customer_id is not null and occurred_at >= public.orbit_ts(v_ps) and occurred_at < public.orbit_ts(v_pe + 1)),
       cur as (select distinct customer_id from public.revenue_transactions where workspace_id = p_ws and type = 'payment'
                  and status = 'succeeded' and customer_id is not null and occurred_at >= lo and occurred_at < hi)
  select (select count(*) from prev) as base, (select count(*) from prev where customer_id in (select customer_id from cur)) as kept into k;
  select count(*) into v_lapsed from public.customers cu
   where cu.workspace_id = p_ws and cu.acquired_at < hi
     and not exists (select 1 from public.revenue_subscriptions s where s.customer_id = cu.id and public.orbit_live_at(s, hi))
     and coalesce((select max(t.occurred_at) from public.revenue_transactions t where t.customer_id = cu.id and t.type = 'payment'
                     and t.status = 'succeeded' and t.occurred_at < hi), cu.acquired_at) < hi - make_interval(days => 90);
  v_money := public.orbit_totals(p_ws, p_cur, p_s, p_e, null, null, false);
  return jsonb_build_object('total_customers', c.total, 'new_customers', c.new, 'active_customers', a.active,
    'paying_customers', a.paying, 'returning_customers', a.returning, 'subscribers_at_start', v_start, 'churned_customers', v_churned,
    'churn_rate_pct', case when v_start > 0 then round(v_churned::numeric / v_start * 100, 2) end,
    'retention_rate_pct', case when k.base > 0 then round(k.kept::numeric / k.base * 100, 2) end,
    'lapsed_customers', v_lapsed, 'avg_spend_per_customer_cents', v_money->'avg_revenue_per_customer');
end $$;

create or replace function public.orbit_ltv(p_ws uuid, p_cur text, p_e date) returns jsonb
language plpgsql stable as $$
declare hi timestamptz := public.orbit_ts(p_e + 1); r record; v_first date := date_trunc('month', public.orbit_today()::timestamp)::date;
  v_start bigint := 0; v_churned bigint := 0; i int; ms date; me date; a bigint; ch bigint; v_mrr jsonb;
  v_pred bigint; v_reason text;
begin
  select coalesce(sum(case when type = 'payment' and status = 'succeeded' then amount_cents when type = 'refund' and status = 'succeeded' then -amount_cents else 0 end), 0)::bigint as net,
         count(distinct customer_id) filter (where type = 'payment' and status = 'succeeded') as payers into r
    from public.revenue_transactions where workspace_id = p_ws and currency = p_cur and customer_id is not null and occurred_at < hi;
  for i in 1..3 loop
    ms := public.orbit_add_months(v_first, -i); me := public.orbit_add_months(v_first, -i + 1);
    select at_start, churned into a, ch from public.orbit_churn_counts(p_ws, public.orbit_ts(ms), public.orbit_ts(me));
    v_start := v_start + a; v_churned := v_churned + ch;
  end loop;
  v_mrr := public.orbit_mrr_now(p_ws, p_cur);
  if v_start < 20 then v_reason := 'Needs at least 20 subscriber-months of history; there are ' || v_start || '.';
  elsif v_churned = 0 then v_reason := 'No subscribers have left recently, so a lifetime can''t be estimated.';
  elsif (v_mrr->>'active_subscriptions')::int = 0 then v_reason := 'There are no active subscriptions in this currency.';
  else v_pred := round((v_mrr->>'mrr_cents')::numeric / (v_mrr->>'active_subscriptions')::numeric / (v_churned::numeric / v_start));
  end if;
  return jsonb_build_object('historical_cents', case when r.payers > 0 then round(r.net::numeric / r.payers) end,
    'customers_counted', r.payers, 'predicted_cents', v_pred, 'predicted_reason', v_reason);
end $$;

create or replace function public.api_customer_summary(p_ws uuid, p_from date default null, p_to date default null,
  p_compare text default 'previous_period', p_currency text default null) returns jsonb
language plpgsql stable as $$
declare v_demo boolean := public.orbit_require(p_ws); v_s date; v_e date; v_ps date; v_pe date; v_cur text;
  v_now jsonb; v_prev jsonb; v_change jsonb; k text; v_cmp jsonb;
begin
  select s, e into v_s, v_e from public.orbit_range(p_from, p_to);
  select ps, pe into v_ps, v_pe from public.orbit_comparison(v_s, v_e, coalesce(p_compare, 'previous_period'));
  v_cur := public.orbit_resolve_currency(p_ws, p_currency);
  v_now := public.orbit_customer_totals(p_ws, v_cur, v_s, v_e);
  if v_ps is not null then
    v_prev := public.orbit_customer_totals(p_ws, v_cur, v_ps, v_pe);
    v_cmp := jsonb_build_object('kind', coalesce(p_compare, 'previous_period'), 'start', v_ps, 'end', v_pe);
    v_change := '{}'::jsonb;
    foreach k in array array['total_customers', 'new_customers', 'active_customers', 'paying_customers', 'returning_customers', 'avg_spend_per_customer_cents'] loop
      v_change := v_change || jsonb_build_object(k, public.orbit_pct((v_now->>k)::numeric, (v_prev->>k)::numeric));
    end loop;
  end if;
  return jsonb_build_object('currency', v_cur, 'available_currencies', public.orbit_currencies(p_ws),
    'range', jsonb_build_object('start', v_s, 'end', v_e), 'comparison', v_cmp, 'current', v_now, 'previous', v_prev, 'change', v_change,
    'ltv', public.orbit_ltv(p_ws, v_cur, v_e), 'data_status', public.orbit_data_status(p_ws), 'is_demo', v_demo);
end $$;

create or replace function public.api_customer_growth(p_ws uuid, p_from date default null, p_to date default null, p_interval text default null)
returns jsonb language plpgsql stable as $$
declare v_demo boolean := public.orbit_require(p_ws); v_s date; v_e date; v_int text; lo timestamptz; hi timestamptz; v_open bigint; v_pts jsonb;
begin
  select s, e into v_s, v_e from public.orbit_range(p_from, p_to);
  v_int := public.orbit_interval(p_interval, v_s, v_e); lo := public.orbit_ts(v_s); hi := public.orbit_ts(v_e + 1);
  select count(*) into v_open from public.customers where workspace_id = p_ws and acquired_at < lo;
  with b as (
    select g::date as d, greatest(g at time zone 'UTC', lo) as bs, least((g + ('1 ' || v_int)::interval) at time zone 'UTC', hi) as be
      from generate_series(date_trunc(v_int, v_s::timestamp), v_e::timestamp, ('1 ' || v_int)::interval) g),
  r as (
    select b.d,
      (select count(*) from public.customers c where c.workspace_id = p_ws and c.acquired_at >= b.bs and c.acquired_at < b.be) as new_c,
      (select count(distinct x.customer_id) from public.revenue_subscriptions x
        where x.workspace_id = p_ws and x.customer_id is not null and x.status = 'canceled'
          and public.orbit_sub_end(x) >= b.bs and public.orbit_sub_end(x) < b.be
          and not exists (select 1 from public.revenue_subscriptions l where l.workspace_id = p_ws and l.customer_id = x.customer_id
                            and public.orbit_live_at(l, b.be))) as churned
      from b),
  q as (select r.*, v_open + sum(new_c) over (order by d) as total from r)
  select coalesce(jsonb_agg(jsonb_build_object('period_start', d, 'new_customers', new_c, 'churned_customers', churned,
           'net_change', new_c - churned, 'total_customers', total) order by d), '[]'::jsonb) into v_pts from q;
  return jsonb_build_object('interval', v_int, 'range', jsonb_build_object('start', v_s, 'end', v_e), 'points', v_pts, 'is_demo', v_demo);
end $$;

create or replace function public.api_new_vs_returning(p_ws uuid, p_from date default null, p_to date default null, p_interval text default null)
returns jsonb language plpgsql stable as $$
declare v_demo boolean := public.orbit_require(p_ws); v_s date; v_e date; v_int text; lo timestamptz; hi timestamptz; v_pts jsonb;
begin
  select s, e into v_s, v_e from public.orbit_range(p_from, p_to);
  v_int := public.orbit_interval(p_interval, v_s, v_e); lo := public.orbit_ts(v_s); hi := public.orbit_ts(v_e + 1);
  with b as (select g::date as d from generate_series(date_trunc(v_int, v_s::timestamp), v_e::timestamp, ('1 ' || v_int)::interval) g),
  paid as (select distinct t.customer_id, date_trunc(v_int, t.occurred_at at time zone 'UTC')::date as d, c.first_purchase_at
             from public.revenue_transactions t join public.customers c on c.id = t.customer_id
            where t.workspace_id = p_ws and t.type = 'payment' and t.status = 'succeeded' and t.customer_id is not null
              and t.occurred_at >= lo and t.occurred_at < hi),
  q as (select b.d,
          count(p.customer_id) filter (where date_trunc(v_int, p.first_purchase_at at time zone 'UTC')::date = b.d) as new_paying,
          count(p.customer_id) filter (where date_trunc(v_int, p.first_purchase_at at time zone 'UTC')::date <> b.d) as returning_paying
          from b left join paid p on p.d = b.d group by b.d)
  select coalesce(jsonb_agg(jsonb_build_object('period_start', d, 'new_paying', new_paying, 'returning_paying', returning_paying) order by d), '[]'::jsonb)
    into v_pts from q;
  return jsonb_build_object('interval', v_int, 'range', jsonb_build_object('start', v_s, 'end', v_e), 'points', v_pts, 'is_demo', v_demo);
end $$;

create or replace function public.api_retention(p_ws uuid, p_months int default 12) returns jsonb
language plpgsql stable as $$
declare v_demo boolean := public.orbit_require(p_ws); v_m int := least(greatest(coalesce(p_months, 12), 2), 24);
  v_this date := date_trunc('month', public.orbit_today()::timestamp)::date; v_start date; i int; k int; cm date; v_size bigint;
  v_counts jsonb; v_pcts jsonb; n bigint; v_out jsonb := '[]'::jsonb; v_h int; v_cells jsonb;
begin
  v_start := public.orbit_add_months(v_this, -v_m);
  with cohort as (select id, date_trunc('month', first_purchase_at at time zone 'UTC')::date as cm from public.customers
                   where workspace_id = p_ws and first_purchase_at >= public.orbit_ts(v_start) and first_purchase_at < public.orbit_ts(v_this)),
       pay as (select distinct customer_id, date_trunc('month', occurred_at at time zone 'UTC')::date as pm from public.revenue_transactions
                where workspace_id = p_ws and type = 'payment' and status = 'succeeded' and customer_id is not null
                  and occurred_at >= public.orbit_ts(v_start) and occurred_at < public.orbit_ts(v_this)),
       cells as (select c.cm, (extract(year from age(p.pm, c.cm)) * 12 + extract(month from age(p.pm, c.cm)))::int as k, count(distinct c.id) as n
                   from cohort c join pay p on p.customer_id = c.id and p.pm >= c.cm group by 1, 2)
  select coalesce(jsonb_object_agg(cells.cm::text || '|' || cells.k, cells.n), '{}'::jsonb) into v_cells from cells;
  for i in 0..v_m - 1 loop
    cm := public.orbit_add_months(v_start, i);
    v_size := (v_cells->>(cm::text || '|0'))::bigint;
    if v_size is null then continue; end if;
    v_h := v_m - i; v_counts := '[]'::jsonb; v_pcts := '[]'::jsonb;
    for k in 0..v_h - 1 loop
      n := coalesce((v_cells->>(cm::text || '|' || k))::bigint, 0);
      v_counts := v_counts || to_jsonb(n); v_pcts := v_pcts || to_jsonb(round(n::numeric / v_size * 100, 1));
    end loop;
    v_out := v_out || jsonb_build_object('cohort_month', cm, 'size', v_size, 'retained', v_counts, 'retained_pct', v_pcts);
  end loop;
  return jsonb_build_object('note', 'Cohort = month of first purchase. Each number counts customers who paid again that many months later. Complete months only.',
    'cohorts', v_out, 'is_demo', v_demo);
end $$;

create or replace function public.api_segments(p_ws uuid, p_by text default 'status', p_currency text default null) returns jsonb
language plpgsql stable as $$
declare v_demo boolean := public.orbit_require(p_ws); v_cur text := public.orbit_resolve_currency(p_ws, p_currency); v_items jsonb; v_total bigint;
begin
  if p_by = 'status' then
    with g as (
      select case when subscription_status = 'active' then 'Subscribers' when subscription_status = 'trialing' then 'On trial'
                  when subscription_status in ('past_due', 'unpaid', 'paused') then 'Payment problems or paused'
                  when subscription_status = 'canceled' then 'Former subscribers' when purchase_count >= 2 then 'Repeat buyers'
                  when purchase_count = 1 then 'Single purchase' end as label,
             count(*) as n, coalesce(sum((spend_by_currency->>v_cur)::bigint), 0)::bigint as spend
        from public.customers where workspace_id = p_ws and acquired_at is not null group by 1),
    o(label, ord) as (values ('Subscribers', 1), ('On trial', 2), ('Payment problems or paused', 3), ('Former subscribers', 4), ('Repeat buyers', 5), ('Single purchase', 6))
    select coalesce(jsonb_agg(jsonb_build_object('label', g.label, 'customers', g.n, 'spend_cents', g.spend) order by o.ord), '[]'::jsonb),
           coalesce(sum(g.spend), 0)::bigint into v_items, v_total from g join o on o.label = g.label;
  elsif p_by = 'value' then
    with s as (select (spend_by_currency->>v_cur)::bigint as spend from public.customers
                where workspace_id = p_ws and coalesce((spend_by_currency->>v_cur)::bigint, 0) > 0),
         t as (select spend, ntile(10) over (order by spend desc) as tile from s),
         g as (select case when tile = 1 then 'Top 10% of customers' when tile <= 5 then 'Next 40%' else 'Bottom 50%' end as label,
                       count(*) as n, sum(spend)::bigint as spend from t group by 1),
         o(label, ord) as (values ('Top 10% of customers', 1), ('Next 40%', 2), ('Bottom 50%', 3))
    select coalesce(jsonb_agg(jsonb_build_object('label', g.label, 'customers', g.n, 'spend_cents', g.spend) order by o.ord), '[]'::jsonb),
           coalesce(sum(g.spend), 0)::bigint into v_items, v_total from g join o on o.label = g.label;
  else raise exception 'Invalid segmentation' using errcode = 'OR422';
  end if;
  select coalesce(jsonb_agg(i || jsonb_build_object('spend_share_pct', case when v_total > 0 then round((i->>'spend_cents')::numeric / v_total * 100, 2) end)), '[]'::jsonb)
    into v_items from jsonb_array_elements(v_items) i;
  return jsonb_build_object('currency', v_cur, 'by', p_by, 'segments', v_items,
    'total_customers', (select coalesce(sum((i->>'customers')::bigint), 0) from jsonb_array_elements(v_items) i),
    'total_spend_cents', v_total, 'is_demo', v_demo);
end $$;

create or replace function public.api_customers(p_ws uuid, p_q text default null, p_status text default null, p_min_spend bigint default null,
  p_max_spend bigint default null, p_inactive_days int default null, p_has_purchases boolean default null, p_sort text default 'created',
  p_order text default 'desc', p_currency text default null, p_limit int default 50, p_offset int default 0) returns jsonb
language plpgsql stable as $$
declare v_cur text; v_q text := nullif(btrim(coalesce(p_q, '')), ''); v_lim int := least(greatest(coalesce(p_limit, 50), 1), 100);
  v_off int := least(greatest(coalesce(p_offset, 0), 0), 100000); v_sort text; v_dir text := case when p_order = 'asc' then 'asc' else 'desc' end;
  v_items jsonb; v_total bigint;
  v_where text := 'c.workspace_id = $1';
begin
  perform public.orbit_require(p_ws);
  v_cur := public.orbit_resolve_currency(p_ws, p_currency);
  v_sort := case coalesce(p_sort, 'created') when 'name' then 'lower(c.name)' when 'email' then 'lower(c.email)'
    when 'first_purchase' then 'c.first_purchase_at' when 'spend' then 'coalesce((c.spend_by_currency->>$2)::bigint, 0)'
    when 'purchases' then 'c.purchase_count' when 'last_activity' then 'c.last_activity_at' when 'created' then 'c.created_at'
    else null end;
  if v_sort is null then raise exception 'Invalid sort' using errcode = 'OR422'; end if;
  if p_status is not null and p_status <> '' and p_status not in ('active','trialing','past_due','unpaid','paused','incomplete','canceled','none') then
    raise exception 'Invalid status' using errcode = 'OR422'; end if;
  execute format($f$
    with rows as (
      select c.id, c.external_id, c.name, c.email, c.first_purchase_at, c.last_activity_at, c.purchase_count, c.subscription_status,
             c.created_at, c.spend_by_currency, coalesce((c.spend_by_currency->>$2)::bigint, 0) as spend_in_cur, count(*) over () as total
        from public.customers c
       where c.workspace_id = $1
         and ($3::text is null or c.name ilike public.orbit_like($3) escape '!' or c.email ilike public.orbit_like($3) escape '!' or c.external_id ilike public.orbit_like($3) escape '!')
         and (nullif($4::text, '') is null or case when $4 = 'none' then c.subscription_status is null else c.subscription_status = $4 end)
         and ($5::bigint is null or coalesce((c.spend_by_currency->>$2)::bigint, 0) >= $5)
         and ($6::bigint is null or coalesce((c.spend_by_currency->>$2)::bigint, 0) <= $6)
         and ($7::int is null or coalesce(c.last_activity_at, c.created_at) < now() - make_interval(days => $7))
         and ($8::boolean is null or (case when $8 then c.purchase_count > 0 else c.purchase_count = 0 end))
       order by %s %s nulls last, c.id limit $9 offset $10)
    select coalesce(jsonb_agg(jsonb_build_object('id', id, 'customer_id', external_id, 'name', name, 'email', email,
             'first_purchase_at', first_purchase_at, 'last_activity_at', last_activity_at, 'purchase_count', purchase_count,
             'subscription_status', subscription_status, 'created_at', created_at, 'lifetime_spend_cents', spend_in_cur,
             'spend_by_currency', coalesce(spend_by_currency, '{}'::jsonb)) ), '[]'::jsonb), coalesce(max(total), 0) from rows$f$, v_sort, v_dir)
  into v_items, v_total using p_ws, v_cur, case when v_q is null then null else v_q end, p_status, p_min_spend, p_max_spend, p_inactive_days,
       p_has_purchases, v_lim, v_off;
  if v_total = 0 and v_off > 0 then
    select count(*) into v_total from public.customers c where c.workspace_id = p_ws
       and (v_q is null or c.name ilike public.orbit_like(v_q) escape '!' or c.email ilike public.orbit_like(v_q) escape '!' or c.external_id ilike public.orbit_like(v_q) escape '!');
  end if;
  return jsonb_build_object('items', v_items, 'total', v_total, 'limit', v_lim, 'offset', v_off, 'currency', v_cur);
end $$;

create or replace function public.api_customer(p_ws uuid, p_id uuid) returns jsonb
language plpgsql stable as $$
declare v_demo boolean := public.orbit_require(p_ws); c record; v_stats jsonb; v_subs jsonb; v_act jsonb; v_tx jsonb;
begin
  select * into c from public.customers where workspace_id = p_ws and id = p_id;
  if not found then raise exception 'Customer not found' using errcode = 'OR404'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('currency', currency, 'paid_cents', paid, 'refunded_cents', refunded, 'net_cents', paid - refunded,
           'payments', payments, 'avg_payment_cents', case when payments > 0 then round(paid::numeric / payments) end) order by currency), '[]'::jsonb) into v_stats
    from (select currency::text as currency,
            coalesce(sum(amount_cents) filter (where type = 'payment' and status = 'succeeded'), 0)::bigint as paid,
            coalesce(sum(amount_cents) filter (where type = 'refund' and status = 'succeeded'), 0)::bigint as refunded,
            count(*) filter (where type = 'payment' and status = 'succeeded') as payments
          from public.revenue_transactions where workspace_id = p_ws and customer_id = p_id group by currency) m;
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'external_id', external_id, 'status', status, 'plan_name', plan_name,
           'billing_interval', billing_interval, 'interval_count', interval_count, 'unit_amount_cents', unit_amount_cents, 'currency', currency,
           'mrr_cents', mrr_cents, 'started_at', started_at, 'canceled_at', canceled_at, 'current_period_end', current_period_end,
           'cancel_at_period_end', (metadata->>'cancel_at_period_end')::boolean) order by started_at desc nulls last), '[]'::jsonb) into v_subs
    from public.revenue_subscriptions where workspace_id = p_ws and customer_id = p_id;
  select coalesce(jsonb_agg(to_jsonb(a) order by a.occurred_at desc, a.id desc), '[]'::jsonb) into v_act from (
    select id, type, description, occurred_at, metadata from public.customer_activity where workspace_id = p_ws and customer_id = p_id
     order by occurred_at desc, id desc limit 50) a;
  v_tx := public.orbit_list_tx(p_ws, null, null, null, null, null, null, null, p_id, null, 20, null);
  return jsonb_build_object('id', c.id, 'customer_id', c.external_id, 'name', c.name, 'email', c.email, 'created_at', c.created_at,
    'acquired_at', c.acquired_at, 'first_purchase_at', c.first_purchase_at, 'last_activity_at', c.last_activity_at,
    'days_since_last_activity', case when c.last_activity_at is not null then floor(extract(epoch from now() - c.last_activity_at) / 86400) end,
    'purchase_count', c.purchase_count, 'subscription_status', c.subscription_status, 'churned_at', c.churned_at,
    'stats_by_currency', v_stats, 'subscriptions', v_subs, 'activity', v_act, 'recent_transactions', v_tx->'items',
    'has_more_transactions', (v_tx->>'next_cursor') is not null, 'is_demo', v_demo);
end $$;

-- ============================================================ demo workspace (clearly labelled sample data)
create or replace function public.api_create_demo_workspace() returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_user uuid := auth.uid(); v_ws uuid; v_today date := public.orbit_today(); v_first date := date_trunc('month', public.orbit_today()::timestamp)::date;
  v_months int := 14; i int; j int; k int; n int := 0; v_month date; v_joined date; v_cur text; v_name text; v_email text; v_cid uuid;
  v_sub uuid; v_plan text; v_price bigint; v_r float; v_cursor date; v_alive boolean; v_canceled date; v_failed boolean; v_tx_id text;
  v_prod text; v_pprice bigint; v_when date; v_cnt int; v_cust int := 0; v_txn int := 0;
  first_names text[] := array['Ada','Ben','Cleo','Dev','Esme','Finn','Gita','Hugo','Ines','Jonah','Kira','Leo','Maya','Noor','Omar','Pia','Quinn','Rafa','Sana','Theo'];
  last_names text[] := array['Archer','Bose','Cole','Duarte','Ellis','Fraser','Gupta','Hale','Ito','Jain','Khan','Lund','Mora','Nash','Ortiz','Park','Reyes','Silva','Tran','Voss'];
  ones text[] := array['Setup package','Template pack','Workshop seat']; one_prices bigint[] := array[29900, 4900, 9900];
  v_pick int; cats text[] := array['Hosting','Software','Payroll','Ads']; bases bigint[] := array[18000,25000,400000,60000];
  grows bigint[] := array[900,400,0,3500];
begin
  if v_user is null then raise exception 'Not signed in' using errcode = 'OR401'; end if;
  if (select count(*) from workspaces where owner_id = v_user and is_demo) >= 3 then
    raise exception 'You already have 3 demo workspaces. Delete one first.' using errcode = 'OR409'; end if;
  insert into workspaces(name, owner_id, is_demo) values ('Demo company (sample data)', v_user, true) returning id into v_ws;
  perform setseed(0.42);
  for i in reverse v_months..1 loop
    v_month := public.orbit_add_months(v_first, -(i - 1));
    for j in 1..(8 + (v_months - i) * 2) loop
      n := n + 1;
      v_joined := v_month + floor(random() * 28)::int;
      if public.orbit_ts(v_joined) > now() then continue; end if;
      v_cur := case when random() < 0.08 then 'eur' else 'usd' end;
      v_name := first_names[1 + floor(random() * 20)::int] || ' ' || last_names[1 + floor(random() * 20)::int];
      v_email := lower(replace(v_name, ' ', '.')) || '.' || n || '@example.com';
      v_cid := gen_random_uuid(); v_cust := v_cust + 1;
      insert into customers(id, workspace_id, source, external_id, name, email, created_at, metadata)
        values (v_cid, v_ws, 'demo', 'demo_cus_' || v_cid, v_name, v_email, public.orbit_ts(v_joined), '{"demo": true}');
      insert into customer_activity(workspace_id, customer_id, type, description, external_id, occurred_at, metadata)
        values (v_ws, v_cid, 'customer_created', 'Customer created (demo)', 'demo_cc_' || v_cid, public.orbit_ts(v_joined) + interval '10 hours', '{"demo": true}');
      if random() < 0.7 then                                          -- subscriber
        v_r := random() * 9;
        if v_r < 5 then v_plan := 'Starter'; v_price := 1900; elsif v_r < 8 then v_plan := 'Pro'; v_price := 4900; else v_plan := 'Team'; v_price := 14900; end if;
        v_sub := gen_random_uuid(); v_cursor := v_joined; v_alive := true; v_canceled := null;
        insert into revenue_subscriptions(id, workspace_id, customer_id, source, external_id, status, plan_name, billing_interval, interval_count,
            unit_amount_cents, quantity, currency, started_at, metadata)
          values (v_sub, v_ws, v_cid, 'demo', 'demo_sub_' || v_sub, 'active', v_plan, 'month', 1, v_price, 1, v_cur, public.orbit_ts(v_joined) + interval '10 hours', '{"demo": true}');
        while v_alive and public.orbit_ts(v_cursor) + interval '10 hours' <= now() loop
          v_failed := random() < 0.02; v_tx_id := 'demo_ch_' || substr(md5(random()::text), 1, 10);
          insert into revenue_transactions(workspace_id, customer_id, subscription_id, source, external_id, type, status, amount_cents, currency, product_name, occurred_at, metadata)
            values (v_ws, v_cid, v_sub, 'demo', v_tx_id, 'payment', case when v_failed then 'failed' else 'succeeded' end, v_price, v_cur, v_plan,
                    public.orbit_ts(v_cursor) + interval '10 hours', '{"demo": true}');
          v_txn := v_txn + 1;
          if not v_failed and random() < 0.015 and public.orbit_ts(v_cursor + 3) + interval '10 hours' <= now() then
            insert into revenue_transactions(workspace_id, customer_id, subscription_id, source, external_id, type, status, amount_cents, currency, product_name, occurred_at, metadata)
              values (v_ws, v_cid, v_sub, 'demo', 'demo_re_' || substr(md5(random()::text), 1, 10), 'refund', 'succeeded', v_price, v_cur, v_plan,
                      public.orbit_ts(v_cursor + 3) + interval '10 hours', jsonb_build_object('demo', true, 'charge_id', v_tx_id));
            v_txn := v_txn + 1;
          end if;
          v_cursor := (date_trunc('month', v_cursor::timestamp) + interval '1 month' + make_interval(days => least(extract(day from v_cursor)::int, 28) - 1))::date;
          if random() < 0.035 then v_alive := false; v_canceled := least(v_cursor, v_today); end if;
        end loop;
        update revenue_subscriptions set status = case when v_alive then 'active' else 'canceled' end,
               canceled_at = case when v_alive then null else public.orbit_ts(v_canceled) + interval '10 hours' end,
               current_period_end = case when v_alive then public.orbit_ts(public.orbit_add_months(v_today, 1)) + interval '10 hours' end
         where id = v_sub;
        insert into customer_activity(workspace_id, customer_id, type, description, external_id, occurred_at, metadata)
          values (v_ws, v_cid, 'subscription_started', 'Subscribed to ' || v_plan || ' (demo)', 'demo_ss_' || v_sub, public.orbit_ts(v_joined) + interval '10 hours', '{"demo": true}');
      else                                                            -- one-time buyer
        v_cnt := (array[1,1,1,2,3])[1 + floor(random() * 5)::int];
        for k in 1..v_cnt loop
          v_pick := 1 + floor(random() * 3)::int; v_prod := ones[v_pick]; v_pprice := one_prices[v_pick];
          v_when := v_joined + floor(random() * 121)::int;
          if public.orbit_ts(v_when) + interval '10 hours' > now() then continue; end if;
          v_tx_id := 'demo_ch_' || substr(md5(random()::text), 1, 10);
          insert into revenue_transactions(workspace_id, customer_id, source, external_id, type, status, amount_cents, currency, product_name, occurred_at, metadata)
            values (v_ws, v_cid, 'demo', v_tx_id, 'payment', 'succeeded', v_pprice, v_cur, v_prod, public.orbit_ts(v_when) + interval '10 hours', '{"demo": true}');
          v_txn := v_txn + 1;
          if random() < 0.03 and public.orbit_ts(v_when + 5) + interval '10 hours' <= now() then
            insert into revenue_transactions(workspace_id, customer_id, source, external_id, type, status, amount_cents, currency, product_name, occurred_at, metadata)
              values (v_ws, v_cid, 'demo', 'demo_re_' || substr(md5(random()::text), 1, 10), 'refund', 'succeeded', v_pprice, v_cur, v_prod,
                      public.orbit_ts(v_when + 5) + interval '10 hours', jsonb_build_object('demo', true, 'charge_id', v_tx_id));
            v_txn := v_txn + 1;
          end if;
        end loop;
      end if;
    end loop;
  end loop;
  for i in reverse v_months..1 loop
    v_month := public.orbit_add_months(v_first, -(i - 1));
    for k in 1..4 loop
      insert into expenses(workspace_id, category, amount_cents, currency, note, incurred_on, created_by)
        values (v_ws, cats[k], greatest(1, bases[k] + grows[k] * (v_months - i) + floor(random() * 4001)::int - 2000), 'usd', 'Demo data',
                v_month + floor(random() * 21)::int, v_user);
    end loop;
  end loop;
  perform public.refresh_customer_rollup(v_ws, null);
  return jsonb_build_object('id', v_ws, 'name', 'Demo company (sample data)', 'is_demo', true, 'created_at', now(), 'role', 'owner',
                            'customers', v_cust, 'transactions', v_txn);
end $$;

create or replace function public.api_delete_demo_workspace(p_ws uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  delete from workspaces where id = p_ws and is_demo and owner_id = auth.uid();
  if not found then raise exception 'Only your own demo workspaces can be deleted here' using errcode = 'OR403'; end if;
end $$;

-- ============================================================ permissions: signed-in users only
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and (p.proname like 'api\_%' or p.proname like 'orbit\_%') loop
    execute format('revoke all on function %s from public, anon', f.sig);
    execute format('grant execute on function %s to authenticated', f.sig);
  end loop;
end $$;

-- Some Supabase projects don't grant table access to signed-in users by default. Grant it explicitly;
-- row-level security still limits every user to their own workspaces.
grant select on public.workspaces, public.workspace_members, public.connected_integrations, public.customers,
  public.revenue_subscriptions, public.revenue_transactions, public.expenses, public.customer_activity,
  public.repositories, public.repository_activity, public.deployments, public.deployment_events, public.sync_runs to authenticated;
grant insert, update, delete on public.expenses to authenticated;

-- Make the new functions visible to the API straight away.
notify pgrst, 'reload schema';
