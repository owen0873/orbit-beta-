import { useMemo } from "react";
import { useDevSeries } from "../../api/hooks";
import { INTERVAL_LABEL, IntervalSeg, axisLabel } from "../../components/IntervalSeg";
import { Kpi } from "../../components/ui";
import { ChartCard, SeriesChart } from "../../components/charts";
import { dateLong, duration, hoursText, int, percent } from "../../lib/format";
import { daysIn } from "../../lib/dates";
import { DevPage, pctChange, type DevCtx } from "./shared";

export function DeliveryPage() {
  return (
    <DevPage title="Delivery rhythm" lead="How often you ship and how long changes take to land, worked out from the deploys and pull requests BLOOM has recorded.">
      {(d) => <Body d={d} />}
    </DevPage>
  );
}

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** Deploys per weekday and the longest stretch of days with none, from one point per day. */
export function rhythm(points: { period_start: string; deployments: number }[]): { byDay: { day: string; deployments: number }[]; longestGap: number } {
  const counts = [0, 0, 0, 0, 0, 0, 0];
  let gap = 0, longest = 0;
  for (const p of points) {
    const wd = (new Date(`${p.period_start}T00:00:00Z`).getUTCDay() + 6) % 7; // Monday first
    counts[wd] += p.deployments;
    if (p.deployments === 0) { gap++; longest = Math.max(longest, gap); } else gap = 0;
  }
  return { byDay: WEEKDAYS.map((day, i) => ({ day, deployments: counts[i] })), longestGap: longest };
}

function Body({ d }: { d: DevCtx }) {
  const { ws, f, repo, interval, s, c, prev, summary, ready, noData } = d;
  const series = useDevSeries(ws, f, interval, repo);
  const daily = useDevSeries(ws, f, "day", repo); // one point per day, for the weekday pattern and the quiet spells
  const points = series.data?.points ?? [];
  const { byDay, longestGap } = useMemo(() => rhythm(daily.data?.points ?? []), [daily.data]);
  const days = daysIn(f.from, f.to);
  const shipped = (c?.deployments ?? 0) > 0;
  const deployDefs = [{ key: "deployments", label: "Deployments" }];
  const landDefs = [{ key: "commits", label: "Commits" }, { key: "prs_merged", label: "PRs merged", color: "#34d399" }];
  return (
    <>
      <div className="grid kpis">
        <Kpi accent label="Deploys per week" loading={summary.isLoading} value={c && c.deploys_per_week.toLocaleString("en", { maximumFractionDigits: 1 })} change={pctChange(c?.deploys_per_week, prev?.deploys_per_week)} foot={d.prevLabel} />
        <Kpi label="Time to merge" loading={summary.isLoading} value={c && hoursText(c.avg_merge_hours)} change={pctChange(c?.avg_merge_hours, prev?.avg_merge_hours)} invert hint="From a pull request opening to it being merged: how long changes take to land" />
        <Kpi label="Pull requests merged" loading={summary.isLoading} value={c && int(c.prs_merged)} change={s?.change?.prs_merged} />
        <Kpi label="Deploy success rate" loading={summary.isLoading} value={c && percent(c.deploy_success_rate_pct)} foot={prev?.deploy_success_rate_pct != null ? `was ${percent(prev.deploy_success_rate_pct)}` : undefined} />
        <Kpi label="Average deploy time" loading={summary.isLoading} value={c && duration(c.avg_deploy_seconds)} change={pctChange(c?.avg_deploy_seconds, prev?.avg_deploy_seconds)} invert />
        <Kpi label="Longest quiet spell" loading={summary.isLoading || daily.isLoading} value={c && (shipped ? `${int(longestGap)} day${longestGap === 1 ? "" : "s"}` : "—")} foot={shipped ? `with no deploy, of ${int(days)} days` : "No deploys in this period"} hint="The longest run of days in this period without a deploy" />
      </div>

      <div className="grid g2">
        <ChartCard ws={ws} id="dev-rhythm" title="How often you ship" sub={`${INTERVAL_LABEL[interval]} deployments`} types={["bar", "line", "area"]} defaults={{ type: "bar" }} series={deployDefs}
          extra={<IntervalSeg value={interval} onChange={d.setInterval} />}
          status={{ loading: !ready || series.isLoading, error: series.error, onRetry: () => series.refetch(), empty: noData || !points.length, emptyTitle: noData ? "No deployments yet" : "Nothing in this period", emptyText: noData ? "Connect GitHub to see your delivery rhythm." : "Try a wider date range." }}>
          {(st) => <SeriesChart ariaLabel="Deployments over time" data={points} xKey="period_start" xFmt={axisLabel(interval)} tipFmt={dateLong} fmt={int} series={deployDefs} settings={st} />}
        </ChartCard>
        <ChartCard ws={ws} id="dev-weekday" title="Which days you ship" sub="Deployments by weekday, whole period" types={["bar", "line"]} defaults={{ type: "bar" }} series={[{ key: "deployments", label: "Deployments" }]}
          status={{ loading: !ready || daily.isLoading, error: daily.error, onRetry: () => daily.refetch(), empty: noData || !shipped, emptyTitle: noData ? "No deployments yet" : "No deploys in this period" }}>
          {(st) => <SeriesChart ariaLabel="Deployments by weekday" data={byDay} xKey="day" xFmt={(v) => String(v)} fmt={int} series={[{ key: "deployments", label: "Deployments" }]} settings={st} allTicks />}
        </ChartCard>
      </div>

      <ChartCard ws={ws} id="dev-landing" title="Changes landing" sub={`${INTERVAL_LABEL[interval]} commits and merged pull requests`} types={["bar", "line", "area"]} defaults={{ type: "bar" }} series={landDefs}
        status={{ loading: !ready || series.isLoading, error: series.error, onRetry: () => series.refetch(), empty: noData || !points.length, emptyTitle: noData ? "No activity yet" : "Nothing in this period" }}>
        {(st) => <SeriesChart ariaLabel="Commits and merged pull requests over time" data={points} xKey="period_start" xFmt={axisLabel(interval)} tipFmt={dateLong} fmt={int} series={landDefs} settings={st} />}
      </ChartCard>
    </>
  );
}
