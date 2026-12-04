import { useMemo } from "react";
import { Link } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { invalidateData, useDeployments, useDevSeries, useDevSummary, useRevenueSeries, useRevenueSummary } from "../../api/hooks";
import { useWorkspace } from "../../workspace/WorkspaceContext";
import { useFilters } from "../../lib/useFilters";
import { useUrlParam } from "../../lib/useUrlParam";
import { FilterBar } from "../../components/FilterBar";
import { INTERVAL_LABEL, IntervalSeg, axisLabel, useInterval } from "../../components/IntervalSeg";
import { ProviderBanner } from "../../components/Status";
import { Banner, Button, Card, Delta, EmptyState, ErrorState, Skeleton } from "../../components/ui";
import { ChartCard, SeriesChart, type Marker } from "../../components/charts";
import { dateLong, dateShort, int, money } from "../../lib/format";
import { pctChange } from "./shared";

const DAY = 86400000;
export const shiftDay = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const today = () => new Date().toISOString().slice(0, 10);

/**
 * Revenue in the 7 days before and the 7 days after a day, from one point per day. The day itself is left out of both.
 * `after` is null until all 7 days have happened (or have data).
 */
export function aroundDay(day: string, revenueByDay: Map<string, number>, lastDay: string): { before: number; after: number | null } {
  let before = 0;
  for (let i = 1; i <= 7; i++) before += revenueByDay.get(shiftDay(day, -i)) ?? 0;
  if (shiftDay(day, 7) > lastDay) return { before, after: null };
  let after = 0;
  for (let i = 1; i <= 7; i++) after += revenueByDay.get(shiftDay(day, i)) ?? 0;
  return { before, after };
}

export function DeploysRevenuePage() {
  const { workspace } = useWorkspace();
  const ws = workspace.id;
  const qc = useQueryClient();
  const { filters, set, interval: auto } = useFilters();
  const [repo, setRepo] = useUrlParam("repo");
  const [interval, setInterval_] = useInterval(auto);

  const revenue = useRevenueSummary(ws, filters);
  const rs = revenue.data;
  const cur = rs?.currency ?? filters.currency ?? "usd";
  const f = useMemo(() => ({ ...filters, currency: rs?.currency ?? filters.currency }), [filters, rs?.currency]);
  const dev = useDevSummary(ws, filters, repo);
  const ds = dev.data;
  const revSeries = useRevenueSeries(ws, f, interval, !!rs);
  const devSeries = useDevSeries(ws, filters, interval, repo);

  // revenue connected? (older servers only know about Stripe)
  const revenueOn = !!rs && (rs.data_status.revenue_connected ?? rs.data_status.stripe_connected);
  const noDeploys = !!ds && !ds.is_demo && !ds.has_data;
  const noRevenue = !!rs && !rs.is_demo && (!revenueOn || !rs.data_status.has_transactions);

  const merged = useMemo(() => {
    const m = new Map<string, { period_start: string; net_revenue: number | null; deployments: number; failed_deployments: number }>();
    for (const p of revSeries.data?.points ?? []) m.set(p.period_start, { period_start: p.period_start, net_revenue: p.net_revenue, deployments: 0, failed_deployments: 0 });
    for (const p of devSeries.data?.points ?? []) {
      const e = m.get(p.period_start) ?? { period_start: p.period_start, net_revenue: null, deployments: 0, failed_deployments: 0 };
      e.deployments = p.deployments; e.failed_deployments = p.failed_deployments;
      m.set(p.period_start, e);
    }
    return [...m.values()].sort((a, b) => (a.period_start < b.period_start ? -1 : 1));
  }, [revSeries.data, devSeries.data]);
  const markers: Marker[] = merged.filter((p) => p.deployments > 0).map((p) => ({ x: p.period_start, label: String(p.deployments), color: p.failed_deployments > 0 ? "rgba(248,113,113,.8)" : "rgba(52,211,153,.75)" }));
  const x = axisLabel(interval);
  const loadingBoth = !rs || !ds || revSeries.isLoading || devSeries.isLoading;
  const revDefs = [{ key: "net_revenue", label: "Net revenue" }];
  const depDefs = [{ key: "deployments", label: "Deployments" }, { key: "failed_deployments", label: "Failed", color: "#f87171" }];

  return (
    <div className="page">
      <div className="page-head">
        <div className="grow"><h1>Deploys beside revenue</h1><p>Each release marked on your revenue, so “what changed?” has something to point at.</p></div>
        <Button size="sm" onClick={() => void invalidateData(qc)} loading={revenue.isFetching || dev.isFetching}>Refresh</Button>
      </div>
      <FilterBar filters={filters} set={set} currencies={rs?.available_currencies} showCompare={false}>
        {ds && ds.repositories.length > 1 && (
          <>
            <label className="sr-only" htmlFor="f-repo">Repository</label>
            <select id="f-repo" className="select" value={repo ?? ""} onChange={(e) => setRepo(e.target.value || undefined)} style={{ maxWidth: 240 }}>
              <option value="">All repositories</option>
              {ds.repositories.map((r) => <option key={r.id} value={r.id}>{r.full_name}</option>)}
            </select>
          </>
        )}
      </FilterBar>

      <ProviderBanner provider="github" status={ds?.status} isDemo={ds?.is_demo} hasData={ds?.has_data} />
      {!ds?.is_demo && noRevenue && (
        <Banner kind="info" action={<Link className="btn sm" to={`/${ws}/integrations`}>Integrations</Link>}>
          <b>{revenueOn ? "No revenue has been imported yet." : "Revenue isn't connected."}</b> The deployments are shown, but there is no revenue to put beside them. Connect Stripe or Shopify to see both together.
        </Banner>
      )}
      {revenue.isError && <Card><ErrorState error={revenue.error} onRetry={() => revenue.refetch()} /></Card>}
      {dev.isError && <Card><ErrorState error={dev.error} onRetry={() => dev.refetch()} /></Card>}

      <ChartCard ws={ws} id="dev-vs-revenue" title="Revenue, with releases marked" sub={`${INTERVAL_LABEL[interval]} net revenue. A line marks a period with deployments (green all passed, red some failed); the number is how many.`}
        types={["area", "line", "bar"]} defaults={{ type: "area" }} series={revDefs} extra={<IntervalSeg value={interval} onChange={setInterval_} />}
        status={{ loading: loadingBoth, error: revSeries.error ?? devSeries.error, onRetry: () => { void revSeries.refetch(); void devSeries.refetch(); }, empty: noRevenue || !merged.length, emptyTitle: "No revenue to show", emptyText: "Connect Stripe or Shopify to see revenue here." }}>
        {(st) => <SeriesChart ariaLabel="Net revenue over time with deployments marked" data={merged} xKey="period_start" xFmt={x} tipFmt={dateLong} fmt={(v) => money(v, cur, { compact: true })} series={revDefs} settings={st} markers={markers} />}
      </ChartCard>

      <ChartCard ws={ws} id="dev-vs-revenue-deploys" title="Deployments" sub="On the same dates as the chart above" types={["bar", "line"]} defaults={{ type: "bar" }} series={depDefs}
        status={{ loading: !ds || devSeries.isLoading, error: devSeries.error, onRetry: () => devSeries.refetch(), empty: noDeploys || !merged.length, emptyTitle: noDeploys ? "No deployments yet" : "Nothing in this period", emptyText: noDeploys ? "Connect GitHub to see deployments here." : undefined }}>
        {(st) => <SeriesChart ariaLabel="Deployments over time" data={merged} xKey="period_start" xFmt={x} tipFmt={dateLong} fmt={int} series={depDefs} settings={st} />}
      </ChartCard>

      <BeforeAfter ws={ws} f={f} repo={repo} cur={cur} ready={!!rs} noRevenue={noRevenue} noDeploys={noDeploys} />
      <p className="faint" style={{ fontSize: 12 }}>Dates are UTC · amounts in {cur.toUpperCase()}.</p>
    </div>
  );
}

function BeforeAfter({ ws, f, repo, cur, ready, noRevenue, noDeploys }: { ws: string; f: ReturnType<typeof useFilters>["filters"]; repo: string | undefined; cur: string; ready: boolean; noRevenue: boolean; noDeploys: boolean }) {
  // one point per day, from a week before the range to a week after it (not past today), so every release has its two weeks
  const wide = useMemo(() => ({ ...f, from: shiftDay(f.from, -7), to: shiftDay(f.to, 7) > today() ? today() : shiftDay(f.to, 7), compare: "none" as const }), [f]);
  const daily = useRevenueSeries(ws, wide, "day", ready && !noRevenue);
  const deploys = useDeployments(ws, f, { kind: "deploy", status: "successful", repo });
  const rows = useMemo(() => {
    const pts = daily.data?.points ?? [];
    const byDay = new Map(pts.map((p) => [p.period_start, p.net_revenue as number]));
    const lastDay = pts.length ? pts[pts.length - 1].period_start : "";
    return (deploys.data?.pages[0]?.items ?? []).slice(0, 10).map((r) => ({ r, ...aroundDay(r.at.slice(0, 10), byDay, lastDay) }));
  }, [daily.data, deploys.data]);

  return (
    <Card title="A week before, a week after" sub="Revenue either side of your latest releases" flush>
      {noRevenue || noDeploys ? <EmptyState title="Needs both">{noDeploys ? "Connect GitHub to see your releases." : "Connect Stripe or Shopify to see revenue."}</EmptyState>
        : daily.isLoading || deploys.isLoading ? <div style={{ padding: 18 }}><Skeleton h={200} /></div>
        : daily.isError || deploys.isError ? <ErrorState error={daily.error ?? deploys.error} onRetry={() => { void daily.refetch(); void deploys.refetch(); }} />
        : !rows.length ? <EmptyState title="No releases in this period">Try a wider date range.</EmptyState>
        : (
          <>
            <div className="table-wrap"><table className="t">
              <thead><tr><th>Released</th><th>Repository</th><th>Change</th><th className="r">7 days before</th><th className="r">7 days after</th><th className="r">Difference</th></tr></thead>
              <tbody>{rows.map(({ r, before, after }) => (
                <tr key={r.id}>
                  <td className="muted num">{dateShort(r.at.slice(0, 10))}, {r.at.slice(0, 4)}</td>
                  <td><div className="trunc" style={{ maxWidth: 200 }} title={r.repository.full_name}>{r.repository.full_name}</div></td>
                  <td><div className="trunc" style={{ maxWidth: 280 }} title={r.commit_message ?? ""}>{r.commit_message ?? <span className="faint">—</span>}</div></td>
                  <td className="r num">{money(before, cur)}</td>
                  <td className="r num">{after == null ? <span className="faint">not yet</span> : money(after, cur)}</td>
                  <td className="r">{after == null ? <span className="faint">—</span> : <Delta value={pctChange(after, before)} label="Revenue after compared with before" />}</td>
                </tr>))}</tbody>
            </table></div>
            <p className="faint" style={{ fontSize: 12.5, padding: "12px 22px 18px" }}>
              This only sets two weeks of revenue side by side. It can't show that a release caused the difference: weekends, campaigns, seasons and other releases move revenue too.
            </p>
          </>
        )}
    </Card>
  );
}
