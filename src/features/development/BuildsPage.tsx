import { useDevSeries, useRepositories } from "../../api/hooks";
import { INTERVAL_LABEL, IntervalSeg, axisLabel } from "../../components/IntervalSeg";
import { Kpi } from "../../components/ui";
import { ChartCard, PartsChart, SeriesChart } from "../../components/charts";
import { dateLong, duration, int, percent, timeAgo } from "../../lib/format";
import { DevPage, RunsCard, pctChange, type DevCtx } from "./shared";

export function BuildsPage() {
  return (
    <DevPage title="Build failures" lead="Which builds broke, where, and who triggered them. Failed builds first.">
      {(d) => <Body d={d} />}
    </DevPage>
  );
}

function Body({ d }: { d: DevCtx }) {
  const { ws, f, repo, interval, s, c, prev, summary, ready, noData } = d;
  const series = useDevSeries(ws, f, interval, repo);
  const repos = useRepositories(ws, ready && !noData);
  const points = series.data?.points ?? [];
  const defs = [{ key: "builds", label: "Builds" }, { key: "failed_builds", label: "Failed", color: "#f87171" }];
  const failing = (repos.data?.items ?? []).filter((r) => r.tracking_enabled && r.failed_builds_30d > 0).sort((a, b) => b.failed_builds_30d - a.failed_builds_30d).slice(0, 8);
  return (
    <>
      <div className="grid kpis">
        <Kpi accent label="Failed builds" loading={summary.isLoading} value={c && int(c.failed_builds)} change={s?.change?.failed_builds} invert foot={d.prevLabel} hint="CI runs that failed or timed out" />
        <Kpi label="Builds" loading={summary.isLoading} value={c && int(c.builds)} change={s?.change?.builds} />
        <Kpi label="Success rate" loading={summary.isLoading} value={c && percent(c.build_success_rate_pct)} foot={prev?.build_success_rate_pct != null ? `was ${percent(prev.build_success_rate_pct)}` : undefined} hint="Successful builds out of the ones that finished" />
        <Kpi label="Average build time" loading={summary.isLoading} value={c && duration(c.avg_build_seconds)} change={pctChange(c?.avg_build_seconds, prev?.avg_build_seconds)} invert />
        <Kpi label="Last failure" loading={summary.isLoading} value={c && (c.last_failure_at ? timeAgo(c.last_failure_at) : "None")} foot={c?.last_failure_at ? dateLong(c.last_failure_at) : "Nothing failed in this period"} hint="The most recent failed build or deploy" />
      </div>

      <div className="grid g2">
        <ChartCard ws={ws} id="dev-builds" title="Builds and failures" sub={`${INTERVAL_LABEL[interval]}`} types={["bar", "line", "area"]} defaults={{ type: "bar" }} series={defs}
          extra={<IntervalSeg value={interval} onChange={d.setInterval} />}
          status={{ loading: !ready || series.isLoading, error: series.error, onRetry: () => series.refetch(), empty: noData || !points.length, emptyTitle: noData ? "No builds yet" : "Nothing in this period", emptyText: noData ? "Connect GitHub to see builds here." : "Try a wider date range." }}>
          {(st) => <SeriesChart ariaLabel="Builds and failed builds over time" data={points} xKey="period_start" xFmt={axisLabel(interval)} tipFmt={dateLong} fmt={int} series={defs} settings={st} />}
        </ChartCard>
        <ChartCard ws={ws} id="dev-failing" title="Failing most" sub="Failed builds by repository, last 30 days" types={["hbar", "donut"]} defaults={{ type: "hbar" }} parts={failing.map((r) => r.full_name)}
          status={{ loading: !ready || repos.isLoading, error: repos.error, onRetry: () => repos.refetch(), empty: noData || !failing.length, emptyTitle: noData ? "No builds yet" : "No failed builds", emptyText: noData ? undefined : "Nothing has failed in the last 30 days." }}>
          {(st) => <PartsChart ariaLabel="Failed builds by repository" rows={failing.map((r) => ({ label: r.full_name, value: r.failed_builds_30d }))} fmt={int} settings={st} />}
        </ChartCard>
      </div>

      <RunsCard ws={ws} f={f} repo={repo} kind="build" defaultStatus="failed" title="Builds" sub="Failed builds are shown first. Change the result to see the rest." noData={noData} />
    </>
  );
}
