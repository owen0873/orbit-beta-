import { useState, type ReactNode } from "react";
import { useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { invalidateData, useDeployments, useDevSummary } from "../../api/hooks";
import type { DeploymentRow, DevSummary, DevTotals, RunStatus } from "../../api/types";
import { useWorkspace } from "../../workspace/WorkspaceContext";
import { useFilters, type Filters } from "../../lib/useFilters";
import { useUrlParam } from "../../lib/useUrlParam";
import { useDebounced } from "../../lib/useDebounced";
import { FilterBar } from "../../components/FilterBar";
import { SearchBox } from "../../components/SearchBox";
import { ProviderBanner, sentence } from "../../components/Status";
import { Badge, Button, Card, EmptyState, ErrorState, KpiEmpty, Skeleton } from "../../components/ui";
import { dateShort, dateTime, dateTimeShort, duration, safeHref } from "../../lib/format";
import { useInterval, type Interval } from "../../components/IntervalSeg";

/** % change from `prev` to `cur`, or null when there is nothing to compare with. */
export const pctChange = (cur: number | null | undefined, prev: number | null | undefined): number | null =>
  cur == null || prev == null || prev === 0 ? null : ((cur - prev) / Math.abs(prev)) * 100;

export interface DevCtx {
  ws: string;
  f: Filters;
  repo: string | undefined;
  interval: Interval;
  setInterval: (i: Interval) => void;
  summary: UseQueryResult<DevSummary>;
  s: DevSummary | undefined;
  c: DevTotals | undefined;
  prev: DevTotals | null | undefined;
  /** connected but nothing imported yet, or not connected at all */
  noData: boolean;
  ready: boolean;
  prevLabel: string | undefined;
}

/** The frame every GitHub page shares: title, date range, repository filter, the honest status line, then the page's own content. */
export function DevPage({ title, lead, showCompare = true, children }: { title: string; lead: string; showCompare?: boolean; children: (d: DevCtx) => ReactNode }) {
  const { workspace } = useWorkspace();
  const ws = workspace.id;
  const qc = useQueryClient();
  const { filters, set, interval: auto } = useFilters();
  const [repo, setRepo] = useUrlParam("repo");
  const [interval, setInterval_] = useInterval(auto);
  const summary = useDevSummary(ws, filters, repo);
  const s = summary.data;
  const ctx: DevCtx = {
    ws, f: filters, repo, interval, setInterval: setInterval_, summary, s, c: s?.current, prev: s?.previous,
    noData: !!s && !s.is_demo && !s.has_data, ready: !!s,
    prevLabel: s?.comparison ? `vs ${dateShort(s.comparison.start)} – ${dateShort(s.comparison.end)}` : undefined,
  };
  return (
    <div className="page">
      <div className="page-head">
        <div className="grow"><h1>{title}</h1><p>{lead}</p></div>
        <Button size="sm" onClick={() => void invalidateData(qc)} loading={summary.isFetching}>Refresh</Button>
      </div>
      <FilterBar filters={filters} set={set} showCompare={showCompare}>
        {s && s.repositories.length > 1 && (
          <>
            <label className="sr-only" htmlFor="f-repo">Repository</label>
            <select id="f-repo" className="select" value={repo ?? ""} onChange={(e) => setRepo(e.target.value || undefined)} style={{ maxWidth: 240 }}>
              <option value="">All repositories</option>
              {repo && !s.repositories.some((r) => r.id === repo) && <option value={repo}>Selected repository</option>}
              {s.repositories.map((r) => <option key={r.id} value={r.id}>{r.full_name}</option>)}
            </select>
          </>
        )}
      </FilterBar>
      <ProviderBanner provider="github" status={s?.status} isDemo={s?.is_demo} hasData={s?.has_data} />
      {summary.isError && <Card><ErrorState error={summary.error} onRetry={() => summary.refetch()} /></Card>}
      <KpiEmpty.Provider value={ctx.noData}>{children(ctx)}</KpiEmpty.Provider>
      <p className="faint" style={{ fontSize: 12 }}>Dates are UTC · only repositories switched on in Integrations are counted.</p>
    </div>
  );
}

const RUN_KIND: Record<RunStatus, "pos" | "neg" | "accent" | "warn" | undefined> = { successful: "pos", failed: "neg", in_progress: "accent", queued: "warn", cancelled: undefined };
export const RunBadge = ({ status }: { status: RunStatus }) => <Badge kind={RUN_KIND[status]} plain={status === "cancelled"}>{sentence(status)}</Badge>;

function RunRow({ r, kind }: { r: DeploymentRow; kind: "deploy" | "build" }) {
  const href = safeHref(r.run_url);
  return (
    <tr>
      <td className="muted num" title={dateTime(r.at)}>{dateTimeShort(r.at)}</td>
      <td><div className="trunc" style={{ maxWidth: 210 }} title={r.repository.full_name}>{r.repository.full_name}</div></td>
      {kind === "deploy"
        ? <td>{r.environment ? <Badge plain>{r.environment}</Badge> : <span className="faint">—</span>}</td>
        : <td><div className="trunc" style={{ maxWidth: 190 }} title={r.workflow_name ?? ""}>{r.workflow_name ?? "—"}</div>{r.branch && <div className="faint trunc" style={{ fontSize: 12, maxWidth: 190 }}>{r.branch}</div>}</td>}
      <td>
        <div className="trunc" style={{ maxWidth: 280 }} title={r.commit_message ?? ""}>{r.commit_message ?? <span className="faint">—</span>}</div>
        {r.commit_sha && <div className="faint num" style={{ fontSize: 12 }}>{r.commit_sha.slice(0, 7)}{kind === "deploy" && r.branch ? ` · ${r.branch}` : ""}</div>}
      </td>
      <td className="muted">{r.triggered_by ?? "—"}</td>
      <td><RunBadge status={r.status} />{r.failure_message && <div className="faint trunc" style={{ fontSize: 12, maxWidth: 200 }} title={r.failure_message}>{r.failure_message}</div>}</td>
      <td className="r num">{duration(r.duration_seconds)}</td>
      <td>{href ? <a className="plan-link" href={href} target="_blank" rel="noopener noreferrer" aria-label={`Open run in GitHub (${r.repository.full_name})`}>View</a> : null}</td>
    </tr>
  );
}

/** The list of deployments or builds, newest first, with a result filter and search. */
export function RunsCard({ ws, f, repo, kind, defaultStatus = "", title, sub, noData }: {
  ws: string; f: Filters; repo: string | undefined; kind: "deploy" | "build"; defaultStatus?: string; title: string; sub: string; noData: boolean;
}) {
  const [status, setStatus] = useState(defaultStatus);
  const [q, setQ] = useState("");
  const dq = useDebounced(q.trim(), 300);
  const query = useDeployments(ws, f, { kind, status: status || undefined, repo, q: dq || undefined });
  const rows = query.data?.pages.flatMap((p) => p.items) ?? [];
  const what = kind === "deploy" ? "deployments" : "builds";
  return (
    <Card title={title} sub={sub}
      actions={<div className="row wrap">
        <label className="sr-only" htmlFor={`r-status-${kind}`}>Result</label>
        <select id={`r-status-${kind}`} className="select" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">Any result</option>
          {(["successful", "failed", "in_progress", "queued", "cancelled"] as const).map((v) => <option key={v} value={v}>{sentence(v)}</option>)}
        </select>
        <SearchBox value={q} onChange={setQ} label={`Search ${what}`} placeholder="Commit, branch or person" width={250} />
      </div>} flush>
      {noData ? <EmptyState title={`No ${what} yet`}>Connect GitHub to see {what} here.</EmptyState>
        : query.isLoading ? <div style={{ padding: 18 }}><Skeleton h={240} /></div>
        : query.isError ? <ErrorState error={query.error} onRetry={() => query.refetch()} />
        : !rows.length ? <EmptyState title={`No matching ${what}`}>{status === "failed" && !q ? `No failed ${what} in this period. That's the good kind of empty.` : "Try a wider date range or clear the filters."}</EmptyState>
        : (
          <>
            <div className="table-wrap"><table className="t">
              <thead><tr><th>When</th><th>Repository</th><th>{kind === "deploy" ? "Environment" : "Workflow"}</th><th>Change</th><th>By</th><th>Result</th><th className="r">Took</th><th><span className="sr-only">Link</span></th></tr></thead>
              <tbody>{rows.map((r) => <RunRow key={r.id} r={r} kind={kind} />)}</tbody>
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
