import { useState } from "react";
import { useDevActivity, useDevSeries } from "../../api/hooks";
import type { ActivityRow, ActivityType } from "../../api/types";
import { INTERVAL_LABEL, IntervalSeg, axisLabel } from "../../components/IntervalSeg";
import { SearchBox } from "../../components/SearchBox";
import { Badge, Button, Card, EmptyState, ErrorState, Kpi, Skeleton } from "../../components/ui";
import { ChartCard, SeriesChart } from "../../components/charts";
import { useDebounced } from "../../lib/useDebounced";
import { dateLong, dateTime, dateTimeShort, hoursText, int, safeHref } from "../../lib/format";
import { DevPage, pctChange, type DevCtx } from "./shared";

export function ActivityPage() {
  return (
    <DevPage title="Activity" lead="Commits, pull requests and releases across your repositories.">
      {(d) => <Body d={d} />}
    </DevPage>
  );
}

const TYPE_LABEL: Record<ActivityType, string> = { commit: "Commit", pull_request_opened: "PR opened", pull_request_merged: "PR merged", release: "Release" };
const TYPE_KIND: Record<ActivityType, "pos" | "accent" | "warn" | undefined> = { commit: undefined, pull_request_opened: "accent", pull_request_merged: "pos", release: "warn" };

function Body({ d }: { d: DevCtx }) {
  const { ws, f, repo, interval, s, c, prev, summary, ready, noData } = d;
  const series = useDevSeries(ws, f, interval, repo);
  const points = series.data?.points ?? [];
  const defs = [{ key: "commits", label: "Commits" }, { key: "prs_merged", label: "PRs merged", color: "#34d399" }, { key: "releases", label: "Releases", color: "#fbbf24" }];
  return (
    <>
      <div className="grid kpis">
        <Kpi accent label="Commits" loading={summary.isLoading} value={c && int(c.commits)} change={s?.change?.commits} foot={d.prevLabel} />
        <Kpi label="PRs merged" loading={summary.isLoading} value={c && int(c.prs_merged)} change={s?.change?.prs_merged} />
        <Kpi label="PRs opened" loading={summary.isLoading} value={c && int(c.prs_opened)} change={pctChange(c?.prs_opened, prev?.prs_opened)} />
        <Kpi label="Releases" loading={summary.isLoading} value={c && int(c.releases)} change={pctChange(c?.releases, prev?.releases)} />
        <Kpi label="Contributors" loading={summary.isLoading} value={c && int(c.contributors)} change={s?.change?.contributors} hint="People who committed or opened or merged a pull request" />
        <Kpi label="Time to merge" loading={summary.isLoading} value={c && hoursText(c.avg_merge_hours)} change={pctChange(c?.avg_merge_hours, prev?.avg_merge_hours)} invert hint="From a pull request opening to it being merged, on average" />
      </div>

      <ChartCard ws={ws} id="dev-activity" title="Activity over time" sub={INTERVAL_LABEL[interval]} types={["bar", "line", "area"]} defaults={{ type: "bar", hidden: ["releases"] }} series={defs}
        extra={<IntervalSeg value={interval} onChange={d.setInterval} />}
        status={{ loading: !ready || series.isLoading, error: series.error, onRetry: () => series.refetch(), empty: noData || !points.length, emptyTitle: noData ? "No activity yet" : "Nothing in this period", emptyText: noData ? "Connect GitHub to see activity here." : "Try a wider date range." }}>
        {(st) => <SeriesChart ariaLabel="Commits, merged pull requests and releases over time" data={points} xKey="period_start" xFmt={axisLabel(interval)} tipFmt={dateLong} fmt={int} series={defs} settings={st} />}
      </ChartCard>

      <Feed ws={ws} f={f} repo={repo} noData={noData} />
    </>
  );
}

function FeedRow({ a }: { a: ActivityRow }) {
  const href = safeHref(a.url);
  const title = a.title ?? a.ref ?? a.external_id;
  return (
    <tr>
      <td className="muted num" title={dateTime(a.occurred_at)}>{dateTimeShort(a.occurred_at)}</td>
      <td><Badge kind={TYPE_KIND[a.type]} plain={!TYPE_KIND[a.type]}>{TYPE_LABEL[a.type]}</Badge></td>
      <td><div className="trunc" style={{ maxWidth: 420 }} title={title}>{href ? <a className="plan-link" href={href} target="_blank" rel="noopener noreferrer">{title}</a> : title}</div></td>
      <td><div className="trunc" style={{ maxWidth: 210 }} title={a.repository.full_name}>{a.repository.full_name}</div></td>
      <td className="muted">{a.actor ?? "—"}</td>
    </tr>
  );
}

function Feed({ ws, f, repo, noData }: { ws: string; f: DevCtx["f"]; repo: string | undefined; noData: boolean }) {
  const [type, setType] = useState("");
  const [q, setQ] = useState("");
  const dq = useDebounced(q.trim(), 300);
  const query = useDevActivity(ws, f, { type: type || undefined, repo, q: dq || undefined });
  const rows = query.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <Card title="Latest activity" sub="Newest first"
      actions={<div className="row wrap">
        <label className="sr-only" htmlFor="a-type">Type</label>
        <select id="a-type" className="select" value={type} onChange={(e) => setType(e.target.value)}>
          <option value="">Everything</option>
          {(Object.keys(TYPE_LABEL) as ActivityType[]).map((t) => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}
        </select>
        <SearchBox value={q} onChange={setQ} label="Search activity" placeholder="Message, title or person" width={210} />
      </div>} flush>
      {noData ? <EmptyState title="No activity yet">Connect GitHub to see commits and pull requests here.</EmptyState>
        : query.isLoading ? <div style={{ padding: 18 }}><Skeleton h={240} /></div>
        : query.isError ? <ErrorState error={query.error} onRetry={() => query.refetch()} />
        : !rows.length ? <EmptyState title="Nothing matches">Try a wider date range or clear the filters.</EmptyState>
        : (
          <>
            <div className="table-wrap"><table className="t">
              <thead><tr><th>When</th><th>Type</th><th>What</th><th>Repository</th><th>By</th></tr></thead>
              <tbody>{rows.map((a) => <FeedRow key={a.id} a={a} />)}</tbody>
            </table></div>
            <div className="row" style={{ padding: "12px 18px", justifyContent: "space-between" }}>
              <span className="faint" style={{ fontSize: 12.5 }}>Showing {rows.length}{query.hasNextPage ? "+" : ""}</span>
              {query.hasNextPage && <Button size="sm" onClick={() => query.fetchNextPage()} loading={query.isFetchingNextPage}>Load more</Button>}
            </div>
          </>
        )}
    </Card>
  );
}
