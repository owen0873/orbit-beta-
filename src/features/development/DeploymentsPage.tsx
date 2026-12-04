import { useDevSeries } from "../../api/hooks";
import { INTERVAL_LABEL, IntervalSeg, axisLabel } from "../../components/IntervalSeg";
import { Kpi } from "../../components/ui";
import { ChartCard, SeriesChart } from "../../components/charts";
import { dateLong, duration, int, percent, timeAgo } from "../../lib/format";
import { DevPage, RunsCard, pctChange, type DevCtx } from "./shared";

export function DeploymentsPage() {
  return (
    <DevPage title="Deployments" lead="Every deploy from GitHub: who shipped it, when, and whether it worked.">
      {(d) => <Body d={d} />}
    </DevPage>
  );
}

function Body({ d }: { d: DevCtx }) {
  const { ws, f, repo, interval, s, c, prev, summary, ready, noData } = d;
  const series = useDevSeries(ws, f, interval, repo);
  const points = series.data?.points ?? [];
  const sr = { name: "Deployments", failed: "Failed" };
  const defs = [{ key: "deployments", label: sr.name }, { key: "failed_deployments", label: sr.failed, color: "#f87171" }];
  return (
    <>
      <div className="grid kpis">
        <Kpi accent label="Deployments" loading={summary.isLoading} value={c && int(c.deployments)} change={s?.change?.deployments} foot={d.prevLabel} hint="Deploys to an environment, from GitHub Deployments or your deploy workflows" />
        <Kpi label="Success rate" loading={summary.isLoading} value={c && percent(c.deploy_success_rate_pct)} foot={prev?.deploy_success_rate_pct != null ? `was ${percent(prev.deploy_success_rate_pct)}` : undefined} hint="Successful deploys out of the ones that finished" />
        <Kpi label="Failed" loading={summary.isLoading} value={c && int(c.failed_deployments)} change={s?.change?.failed_deployments} invert />
        <Kpi label="Per week" loading={summary.isLoading} value={c && c.deploys_per_week.toLocaleString("en", { maximumFractionDigits: 1 })} change={pctChange(c?.deploys_per_week, prev?.deploys_per_week)} />
        <Kpi label="Average time" loading={summary.isLoading} value={c && duration(c.avg_deploy_seconds)} change={pctChange(c?.avg_deploy_seconds, prev?.avg_deploy_seconds)} invert hint="From start to finish, for deploys that finished" />
        <Kpi label="Last deploy" loading={summary.isLoading} value={c && (c.last_deploy_at ? timeAgo(c.last_deploy_at) : "—")} foot={c?.last_deploy_at ? dateLong(c.last_deploy_at) : "None in this period"} />
      </div>

      <ChartCard ws={ws} id="dev-deploys" title="Deployments over time" sub={`${INTERVAL_LABEL[interval]}, with the ones that failed`} types={["bar", "line", "area"]} defaults={{ type: "bar" }} series={defs}
        extra={<IntervalSeg value={interval} onChange={d.setInterval} />}
        status={{ loading: !ready || series.isLoading, error: series.error, onRetry: () => series.refetch(), empty: noData || !points.length, emptyTitle: noData ? "No deployments yet" : "Nothing in this period", emptyText: noData ? "Connect GitHub to see deployments here." : "Try a wider date range." }}>
        {(st) => <SeriesChart ariaLabel="Deployments over time" data={points} xKey="period_start" xFmt={axisLabel(interval)} tipFmt={dateLong} fmt={int} series={defs} settings={st} />}
      </ChartCard>

      <RunsCard ws={ws} f={f} repo={repo} kind="deploy" title="Deployment timeline" sub="Every deploy in this period, newest first" noData={noData} />
    </>
  );
}
