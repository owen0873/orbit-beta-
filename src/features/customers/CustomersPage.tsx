import { useMemo, useState } from "react";
import { useWorkspace } from "../../workspace/WorkspaceContext";
import { useFilters } from "../../lib/useFilters";
import { useCustomerGrowth, useCustomerSummary, useNewVsReturning, useRetention, useSegments } from "../../api/hooks";
import { FilterBar } from "../../components/FilterBar";
import { DataBanner } from "../../components/Status";
import { Button, Card, ErrorState, Kpi, Segmented, EmptyState, Skeleton } from "../../components/ui";
import { ChartCard, PartsChart, SeriesChart } from "../../components/charts";
import { dateShort, int, monthLabel, money, percent, dateLong } from "../../lib/format";
import { CustomerTable } from "./CustomerTable";
import type { Retention } from "../../api/types";

export function CustomersPage() {
  const { workspace } = useWorkspace();
  const ws = workspace.id;
  const { filters, set, interval } = useFilters();
  const [segBy, setSegBy] = useState<"status" | "value">("status");

  const summary = useCustomerSummary(ws, filters);
  const s = summary.data;
  const cur = s?.currency ?? filters.currency ?? "usd";
  const ready = !!s;
  const growth = useCustomerGrowth(ws, filters, interval);
  const nvr = useNewVsReturning(ws, filters, interval);
  const retention = useRetention(ws);
  const segments = useSegments(ws, segBy, s?.currency);
  const noData = !!s && !s.is_demo && (!(s.data_status.revenue_connected ?? s.data_status.stripe_connected) || s.current.total_customers === 0);
  const xf = (v: string) => (interval === "month" ? monthLabel(v) : dateShort(v));
  const cmp = s?.comparison ? `vs ${dateShort(s.comparison.start)} – ${dateShort(s.comparison.end)}` : undefined;
  const emptyMsg = { empty: noData, emptyTitle: "No customers yet", emptyText: "Connect Stripe or Shopify to see your customers." };

  return (
    <div className="page">
      <div className="page-head">
        <div className="grow"><h1>Customers</h1><p>Who is buying, who is staying and who is slipping away.</p></div>
        <Button size="sm" onClick={() => { summary.refetch(); growth.refetch(); nvr.refetch(); }} loading={summary.isFetching}>Refresh</Button>
      </div>
      <FilterBar filters={filters} set={set} currencies={s?.available_currencies} />
      <DataBanner isDemo={s?.is_demo} status={s?.data_status} />
      {summary.isError && <Card><ErrorState error={summary.error} onRetry={() => summary.refetch()} /></Card>}

      <div className="grid kpis k4">
        <Kpi accent label="Total customers" loading={summary.isLoading} value={s && int(s.current.total_customers)} change={s?.change?.total_customers} foot={cmp} hint="Customers who have paid or hold a subscription. Leads without a purchase aren't counted." />
        <Kpi label="New customers" loading={summary.isLoading} value={s && int(s.current.new_customers)} change={s?.change?.new_customers} foot="First purchase in range" />
        <Kpi label="Active customers" loading={summary.isLoading} value={s && int(s.current.active_customers)} change={s?.change?.active_customers} foot="Paid in the range" />
        <Kpi label="Returning" loading={summary.isLoading} value={s && int(s.current.returning_customers)} change={s?.change?.returning_customers} foot="Paid again after an earlier purchase" />
        <Kpi label="Churned" loading={summary.isLoading} value={s && int(s.current.churned_customers)} foot={s && `Churn ${percent(s.current.churn_rate_pct)}`} hint="Subscribers who ended a subscription in the range" />
        <Kpi label="Retention rate" loading={summary.isLoading} value={s && percent(s.current.retention_rate_pct)} foot={s && `${int(s.current.subscribers_at_start)} subscribers at start`} hint="Of subscribers at the start of the range, the share still subscribed at the end" />
        <Kpi label="Avg customer revenue" loading={summary.isLoading} value={s && money(s.current.avg_spend_per_customer_cents, cur)} change={s?.change?.avg_spend_per_customer_cents} foot="Net spend per paying customer" />
        <Kpi label="Lifetime value" loading={summary.isLoading} value={s && money(s.ltv.historical_cents, cur)} foot={s && (s.ltv.predicted_cents != null ? `Predicted ${money(s.ltv.predicted_cents, cur)}` : (s.ltv.predicted_reason ?? `${int(s.ltv.customers_counted)} customers`))} hint="Historical: average lifetime net spend. Predicted needs enough subscription history." />
      </div>

      <div className="grid g11">
        <ChartCard ws={ws} id="cust-growth" title="Customer growth" sub="New, churned and total customers" types={["area", "line", "bar", "stacked"]} defaults={{ hidden: ["new_customers", "churned_customers"] }}
          series={[{ key: "total_customers", label: "Total" }, { key: "new_customers", label: "New", color: "#34d399" }, { key: "churned_customers", label: "Churned", color: "#f87171" }]}
          status={{ loading: !ready || growth.isLoading, error: growth.error, onRetry: () => growth.refetch(), ...emptyMsg, empty: noData || !growth.data?.points.length }}>
          {(st) => <SeriesChart ariaLabel="Customer growth" data={growth.data?.points ?? []} xKey="period_start" xFmt={xf} tipFmt={(v) => dateLong(v)} fmt={(v) => int(v)}
            series={[{ key: "total_customers", label: "Total" }, { key: "new_customers", label: "New", color: "#34d399" }, { key: "churned_customers", label: "Churned", color: "#f87171" }]}
            settings={st} />}
        </ChartCard>

        <ChartCard ws={ws} id="cust-nvr" title="New vs returning" sub="Paying customers by type" types={["stacked", "bar", "area", "line"]} defaults={{ type: "stacked" }}
          series={[{ key: "new_paying", label: "New" }, { key: "returning_paying", label: "Returning" }]}
          status={{ loading: !ready || nvr.isLoading, error: nvr.error, onRetry: () => nvr.refetch(), ...emptyMsg, empty: noData || !nvr.data?.points.length }}>
          {(st) => <SeriesChart ariaLabel="New versus returning customers" data={nvr.data?.points ?? []} xKey="period_start" xFmt={xf} tipFmt={(v) => dateLong(v)} fmt={(v) => int(v)} series={[{ key: "new_paying", label: "New" }, { key: "returning_paying", label: "Returning" }]} settings={st} />}
        </ChartCard>
      </div>

      <div className="grid g2">
        <RetentionCard data={retention.data} loading={retention.isLoading} error={retention.error} onRetry={() => retention.refetch()} noData={noData} />
        <ChartCard square ws={ws} id="cust-segments" title="Segments" sub={segBy === "status" ? "By subscription status" : "By lifetime spend"} types={["donut", "hbar"]} parts={segments.data?.segments.map((x) => x.label)}
          extra={<Segmented label="Segment by" value={segBy} onChange={setSegBy} options={[{ id: "status", label: "Status" }, { id: "value", label: "Value" }]} />}
          status={{ loading: !ready || segments.isLoading, error: segments.error, onRetry: () => segments.refetch(), empty: noData || !segments.data?.segments.length, emptyTitle: "No segments yet" }}>
          {(st) => <PartsChart ariaLabel="Customer segments" rows={(segments.data?.segments ?? []).map((x) => ({ label: x.label, value: x.customers }))} fmt={(v) => `${int(v)} customers`} settings={st}
            centerLabel={<div><div className="faint" style={{ fontSize: 12 }}>Customers</div><div className="kpi-value num" style={{ fontSize: 22 }}>{int(segments.data?.total_customers)}</div></div>} />}
        </ChartCard>
      </div>

      <CustomerTable ws={ws} currency={s?.currency} currencies={s?.available_currencies} noData={noData} />
    </div>
  );
}

function RetentionCard({ data, loading, error, onRetry, noData }: { data?: Retention; loading: boolean; error: unknown; onRetry: () => void; noData: boolean }) {
  const [mode, setMode] = useState<"pct" | "count">("pct");
  const cohorts = data?.cohorts ?? [];
  const width = useMemo(() => Math.max(0, ...cohorts.map((c) => c.retained.length)), [cohorts]);
  return (
    <Card title="Cohort retention" sub={data?.note ?? "Share of each month's new customers who paid again"} actions={<Segmented label="Show" value={mode} onChange={setMode} options={[{ id: "pct", label: "%" }, { id: "count", label: "Customers" }]} />}>
      {loading ? <Skeleton h={260} /> : error ? <ErrorState error={error} onRetry={onRetry} compact /> : noData || !cohorts.length ? <EmptyState title="No cohorts yet">Cohorts appear once customers have purchase history.</EmptyState> : (
        <div className="table-wrap">
          <div className="heat" style={{ gridTemplateColumns: `78px 46px repeat(${width}, minmax(34px, 1fr))`, minWidth: 78 + 46 + width * 38 }}>
            <div className="faint">Cohort</div><div className="faint">Size</div>
            {Array.from({ length: width }, (_, i) => <div key={i} className="faint" style={{ textAlign: "center" }}>M{i}</div>)}
            {cohorts.map((c) => (
              <div key={c.cohort_month} style={{ display: "contents" }}>
                <div className="muted">{monthLabel(c.cohort_month)}</div><div className="muted num">{c.size}</div>
                {Array.from({ length: width }, (_, i) => {
                  const pct = c.retained_pct[i]; const n = c.retained[i];
                  if (pct == null) return <div key={i} />;
                  return <div key={i} className="heat-cell num" title={`${n} of ${c.size} (${pct.toFixed(1)}%)`} style={{ background: `rgba(139,124,246,${0.12 + (Math.min(pct, 100) / 100) * 0.88})`, color: pct > 55 ? "#0a0b0f" : "#d9d4ff" }}>{mode === "pct" ? Math.round(pct) : n}</div>;
                })}
              </div>
            ))}
          </div>
        </div>
      )}
    </Card>
  );
}
