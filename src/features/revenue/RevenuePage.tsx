import { useMemo, useState } from "react";
import { useWorkspace } from "../../workspace/WorkspaceContext";
import { useFilters } from "../../lib/useFilters";
import { useExpenses, useForecast, useMrrHistory, useRevenueBreakdown, useRevenueSeries, useRevenueSummary } from "../../api/hooks";
import { FilterBar } from "../../components/FilterBar";
import { DataBanner } from "../../components/Status";
import { Badge, Button, Card, ErrorState, Kpi, Segmented } from "../../components/ui";
import { ChartCard, PartsChart, SeriesChart } from "../../components/charts";
import { dateLong, dateShort, int, monthLabel, money, percent } from "../../lib/format";
import { TransactionsCard } from "./TransactionsCard";
import { ExpensesCard } from "./ExpensesCard";
import { labelOf } from "../integrations/providers";

export function RevenuePage() {
  const { workspace } = useWorkspace();
  const ws = workspace.id;
  const { filters, set, interval: autoInterval } = useFilters();
  const [intervalOverride, setIntervalOverride] = useState<"day" | "week" | "month" | null>(null);
  const interval = intervalOverride ?? autoInterval;
  const [by, setBy] = useState<"product" | "source" | "type">("product");

  const summary = useRevenueSummary(ws, filters);
  const cur = summary.data?.currency ?? filters.currency ?? "usd";
  // Fix the chosen currency for every sibling query so they can't disagree with the headline numbers.
  const f = useMemo(() => ({ ...filters, currency: summary.data?.currency ?? filters.currency }), [filters, summary.data?.currency]);
  const ready = !!summary.data;
  const series = useRevenueSeries(ws, f, interval);
  const breakdown = useRevenueBreakdown(ws, f, by);
  const mrrHist = useMrrHistory(ws, summary.data?.currency);
  const forecast = useForecast(ws, summary.data?.currency);
  const expenses = useExpenses(ws, filters);

  const s = summary.data;
  const noData = !!s && !s.is_demo && (!(s.data_status.revenue_connected ?? s.data_status.stripe_connected) || !s.data_status.has_transactions);
  // only offer the sources that are actually connected (plus whichever one the address already asks for)
  const sources = Array.from(new Set([...(s?.data_status.sources ?? (s?.data_status.stripe_connected ? ["stripe"] : [])), ...(filters.source ? [filters.source] : [])]));
  const fm = (v: number) => money(v, cur, { compact: true });
  const loading = summary.isLoading;
  const prevLabel = s?.comparison ? `vs ${dateShort(s.comparison.start)} – ${dateShort(s.comparison.end)}` : undefined;

  const tsData = series.data?.points ?? [];
  const mrrData = (mrrHist.data?.points ?? []).map((p) => ({ ...p, period: p.month }));
  const fcData = useMemo(() => {
    const d = forecast.data;
    if (!d?.available) return [];
    const hist = d.history.map((h) => ({ month: h.month, actual: h.net_revenue_cents as number | null, forecast: null as number | null }));
    // the projection starts from the last real month so the dashed line joins the solid one
    if (hist.length) hist[hist.length - 1].forecast = hist[hist.length - 1].actual;
    return [...hist, ...d.forecast.map((p) => ({ month: p.month, actual: null as number | null, forecast: p.value_cents as number | null }))];
  }, [forecast.data]);

  return (
    <div className="page">
      <div className="page-head">
        <div className="grow"><h1>Revenue</h1><p>Net revenue, recurring revenue and profit, calculated from your connected accounts.</p></div>
        <Button size="sm" onClick={() => { summary.refetch(); series.refetch(); breakdown.refetch(); }} loading={summary.isFetching}>Refresh</Button>
      </div>
      <FilterBar filters={filters} set={set} currencies={s?.available_currencies}>
        <label className="sr-only" htmlFor="f-source">Source</label>
        <select id="f-source" className="select" value={filters.source ?? ""} onChange={(e) => set({ source: e.target.value || undefined })}>
          <option value="">All sources</option>
          {sources.map((x) => <option key={x} value={x}>{labelOf(x)}</option>)}
        </select>
        {breakdown.data && by === "product" && (
          <>
            <label className="sr-only" htmlFor="f-product">Product</label>
            <select id="f-product" className="select" value={filters.product ?? ""} onChange={(e) => set({ product: e.target.value || undefined })} style={{ maxWidth: 200 }}>
              <option value="">All products</option>
              {filters.product && !breakdown.data.rows.some((r) => r.label === filters.product) && <option value={filters.product}>{filters.product}</option>}
              {breakdown.data.rows.map((r) => <option key={r.label} value={r.label}>{r.label}</option>)}
            </select>
          </>
        )}
      </FilterBar>

      <DataBanner isDemo={s?.is_demo} status={s?.data_status} />
      {summary.isError && <Card><ErrorState error={summary.error} onRetry={() => summary.refetch()} /></Card>}
      {s?.filtered && <Badge kind="accent" plain>Filtered view: expenses and profit are hidden because costs aren't tied to a product or source.</Badge>}

      <div className="grid kpis">
        <Kpi accent label="Net revenue" loading={loading} value={s && money(s.current.net_revenue, cur)} change={s?.change?.net_revenue} foot={prevLabel} hint="Successful payments minus refunds, by date" />
        <Kpi label="MRR" loading={loading} value={s && money(s.mrr.mrr_cents, cur)} foot={s && (s.mrr.includes_unpriceable_subscriptions ? "Estimate (usage-based plans)" : `${int(s.mrr.active_subscriptions)} active subscriptions`)} hint="Monthly recurring revenue from active subscriptions, as of now" />
        <Kpi label="ARR" loading={loading} value={s && money(s.mrr.arr_cents, cur, { compact: true })} foot="MRR × 12" />
        <Kpi label="Expenses" loading={loading} value={s && (s.current.expenses == null ? "—" : money(s.current.expenses, cur))} change={s?.change?.expenses} invert foot={s && s.current.expenses == null ? "Hidden while filtered" : "Logged manually"} />
        <Kpi label="Net profit" loading={loading} value={s && (s.current.net_profit == null ? "—" : money(s.current.net_profit, cur))} change={s?.change?.net_profit} foot="Net revenue − expenses" />
        <Kpi label="Revenue / customer" loading={loading} value={s && money(s.current.avg_revenue_per_customer, cur)} foot={s && `${int(s.current.paying_customers)} paying customers`} change={s?.change?.paying_customers} />
      </div>

      <div className="grid g2">
        <ChartCard ws={ws} id="rev-over-time" title="Revenue over time" sub={`${({ day: "Daily", week: "Weekly", month: "Monthly" } as const)[interval]} net revenue`}
          types={["area", "line", "bar"]} defaults={{ type: "area", hidden: ["gross_revenue", "refunds"] }} series={[{ key: "net_revenue", label: "Net revenue" }, { key: "gross_revenue", label: "Gross revenue" }, { key: "refunds", label: "Refunds", color: "#f87171" }]}
          extra={<Segmented label="Interval" value={interval} onChange={setIntervalOverride} options={[{ id: "day", label: "Day" }, { id: "week", label: "Week" }, { id: "month", label: "Month" }]} />}
          status={{ loading: !ready || series.isLoading, error: series.error, onRetry: () => series.refetch(), empty: noData || !tsData.length, emptyTitle: noData ? "No revenue data yet" : "No payments in this period", emptyText: noData ? "Connect Stripe or Shopify to see revenue here." : "Try a wider date range." }}>
          {(st) => <SeriesChart ariaLabel="Revenue over time" data={tsData} xKey="period_start" xFmt={(v) => (interval === "month" ? monthLabel(v) : dateShort(v))} tipFmt={(v) => dateLong(v)} fmt={(v) => money(v, cur, { compact: true })}
            series={[{ key: "net_revenue", label: "Net revenue" }, { key: "gross_revenue", label: "Gross revenue" }, { key: "refunds", label: "Refunds", color: "#f87171" }]}
            settings={st} />}
        </ChartCard>

        <ChartCard ws={ws} id="rev-breakdown" title="Revenue breakdown" sub={`by ${by}, net`} types={["donut", "hbar"]} parts={breakdown.data?.rows.map((r) => r.label)}
          extra={<Segmented label="Break down by" value={by} onChange={setBy} options={[{ id: "product", label: "Product" }, { id: "source", label: "Source" }, { id: "type", label: "Type" }]} />}
          status={{ loading: !ready || breakdown.isLoading, error: breakdown.error, onRetry: () => breakdown.refetch(), empty: noData || !breakdown.data?.rows.length, emptyTitle: "Nothing to break down", emptyText: "No revenue in this period." }}>
          {(st) => <PartsChart ariaLabel={`Revenue by ${by}`} rows={(breakdown.data?.rows ?? []).map((r) => ({ label: r.label, value: r.net_revenue }))} fmt={(v) => money(v, cur)} settings={st}
            centerLabel={<div><div className="faint" style={{ fontSize: 12 }}>Total</div><div className="kpi-value num" style={{ fontSize: 22 }}>{money(breakdown.data?.total_net_revenue ?? 0, cur, { compact: true })}</div></div>} />}
        </ChartCard>
      </div>

      <div className="grid g11">
        <ChartCard ws={ws} id="rev-vs-expenses" title="Revenue vs expenses" sub="Expenses are entered manually below" types={["bar", "area", "line"]} defaults={{ type: "bar", hidden: ["net_profit"] }}
          series={[{ key: "net_revenue", label: "Net revenue" }, { key: "expenses", label: "Expenses", color: "#f472b6" }, { key: "net_profit", label: "Net profit", color: "#34d399" }]}
          status={{ loading: !ready || series.isLoading, error: series.error, onRetry: () => series.refetch(), empty: noData || !tsData.length || s?.filtered, emptyTitle: s?.filtered ? "Not available for filtered views" : "No data", emptyText: s?.filtered ? "Costs aren't tied to a product or source. Clear the filter to compare." : undefined }}>
          {(st) => <SeriesChart ariaLabel="Revenue versus expenses" data={tsData} xKey="period_start" xFmt={(v) => (interval === "month" ? monthLabel(v) : dateShort(v))} tipFmt={(v) => dateLong(v)} fmt={(v) => money(v, cur, { compact: true })}
            series={[{ key: "net_revenue", label: "Net revenue" }, { key: "expenses", label: "Expenses", color: "#f472b6" }, { key: "net_profit", label: "Net profit", color: "#34d399" }]} settings={st} />}
        </ChartCard>

        <ChartCard ws={ws} id="rev-growth" title="Revenue growth" sub="Change vs the previous bucket" types={["bar", "line", "area"]} defaults={{ type: "bar" }}
          series={[{ key: "growth_pct", label: "Growth %" }]}
          status={{ loading: !ready || series.isLoading, error: series.error, onRetry: () => series.refetch(), empty: noData || tsData.length < 2, emptyTitle: "Not enough data", emptyText: "Growth needs at least two periods." }}>
          {(st) => <SeriesChart ariaLabel="Revenue growth percentage" data={tsData} xKey="period_start" xFmt={(v) => (interval === "month" ? monthLabel(v) : dateShort(v))} tipFmt={(v) => dateLong(v)} fmt={(v) => percent(v, 0)} series={[{ key: "growth_pct", label: "Growth %" }]} settings={st} />}
        </ChartCard>
      </div>

      <div className="grid g11">
        <ChartCard ws={ws} id="rev-mrr" title="MRR history" sub={mrrHist.data?.estimated ? "Estimated from current subscription records" : undefined} types={["area", "line", "bar", "stacked"]} defaults={{ hidden: ["new_mrr_cents", "churned_mrr_cents"] }}
          series={[{ key: "mrr_cents", label: "MRR" }, { key: "new_mrr_cents", label: "New", color: "#34d399" }, { key: "churned_mrr_cents", label: "Churned", color: "#f87171" }]}
          status={{ loading: !ready || mrrHist.isLoading, error: mrrHist.error, onRetry: () => mrrHist.refetch(), empty: noData || !mrrData.length, emptyTitle: "No recurring revenue yet", emptyText: "MRR appears once subscriptions are synced." }}>
          {(st) => <SeriesChart ariaLabel="MRR history" data={mrrData} xKey="month" xFmt={monthLabel} fmt={fm} series={[{ key: "mrr_cents", label: "MRR" }, { key: "new_mrr_cents", label: "New", color: "#34d399" }, { key: "churned_mrr_cents", label: "Churned", color: "#f87171" }]} settings={st} />}
        </ChartCard>

        <ChartCard ws={ws} id="rev-forecast" title="Revenue forecast" sub={forecast.data?.available ? `Linear trend over ${forecast.data.based_on_months} months · dashed = projection` : "Projection"} types={["line", "area", "bar"]} defaults={{ type: "line" }}
          series={[{ key: "actual", label: "Actual" }, { key: "forecast", label: "Forecast" }]}
          status={{ loading: !ready || forecast.isLoading, error: forecast.error, onRetry: () => forecast.refetch(), empty: noData || !forecast.data?.available, emptyTitle: "No forecast yet", emptyText: forecast.data?.reason ?? "A forecast needs at least 3 complete months of revenue." }}>
          {(st) => <SeriesChart ariaLabel="Revenue forecast" data={fcData} xKey="month" xFmt={monthLabel} fmt={fm} series={[{ key: "actual", label: "Actual" }, { key: "forecast", label: "Forecast", color: "#f472b6", dash: true }]} settings={st} />}
        </ChartCard>
      </div>

      <TransactionsCard ws={ws} filters={f} currency={cur} noData={noData} />
      <ExpensesCard ws={ws} currency={cur} filters={filters} query={expenses} demo={workspace.is_demo} />
      <p className="faint" style={{ fontSize: 12 }}>Dates are UTC · amounts in {cur.toUpperCase()} · currencies are never combined.</p>
    </div>
  );
}
