import { useState } from "react";
import { useWorkspace } from "../../workspace/WorkspaceContext";
import { useFilters } from "../../lib/useFilters";
import { useUrlParam } from "../../lib/useUrlParam";
import { useChannelSeries, useChannelSummary } from "../../api/hooks";
import { FilterBar } from "../../components/FilterBar";
import { INTERVAL_LABEL, IntervalSeg, axisLabel, useInterval } from "../../components/IntervalSeg";
import { ProviderBanner } from "../../components/Status";
import { Badge, Button, Card, ErrorState, Kpi, KpiEmpty } from "../../components/ui";
import { ChartCard, SeriesChart } from "../../components/charts";
import { compactInt, dateLong, dateShort, int, money, timeAgo } from "../../lib/format";

export function YouTubePage() {
  const { workspace } = useWorkspace();
  const ws = workspace.id;
  const { filters, set, interval: auto } = useFilters();
  const [interval, setInterval_] = useInterval(auto);
  const [channelId, setChannel] = useUrlParam("channel");

  const summary = useChannelSummary(ws, filters, channelId);
  const s = summary.data;
  const ready = !!s;
  const series = useChannelSeries(ws, filters, interval, channelId);
  const ch = s?.channel ?? null;
  const c = s?.current ?? null;
  const noData = !!s && !s.is_demo && !ch;
  const money$ = (v: number | null | undefined) => (v == null ? "—" : money(v, ch?.currency ?? "usd"));
  const prevLabel = s?.comparison ? `vs ${dateShort(s.comparison.start)} – ${dateShort(s.comparison.end)}` : undefined;
  const points = series.data?.points ?? [];
  const x = axisLabel(interval);
  const revenueOn = !!ch?.revenue_enabled;

  return (
    <div className="page">
      <div className="page-head">
        <div className="grow"><h1>YouTube</h1><p>Channel revenue, subscribers and growth from your YouTube channel.</p></div>
        <Button size="sm" onClick={() => { void summary.refetch(); void series.refetch(); }} loading={summary.isFetching}>Refresh</Button>
      </div>
      <FilterBar filters={filters} set={set}>
        {s && s.channels.length > 1 && (
          <>
            <label className="sr-only" htmlFor="f-channel">Channel</label>
            <select id="f-channel" className="select" value={ch?.id ?? ""} onChange={(e) => setChannel(e.target.value || undefined)} style={{ maxWidth: 220 }}>
              {s.channels.map((x) => <option key={x.id} value={x.id}>{x.title}</option>)}
            </select>
          </>
        )}
      </FilterBar>

      <ProviderBanner provider="youtube" status={s?.status} isDemo={s?.is_demo} hasData={!!ch && !!c} />
      {summary.isError && <Card><ErrorState error={summary.error} onRetry={() => summary.refetch()} /></Card>}

      {ch && <ChannelHeader ch={ch} />}

      <KpiEmpty.Provider value={noData}>
      <div className="grid kpis">
        <Kpi accent label="Subscribers" loading={summary.isLoading} value={ch && (ch.subscribers_hidden ? "Hidden" : int(ch.subscribers))}
          foot={ch?.subscribers_hidden ? "The channel hides its count" : c && `${c.net_subs >= 0 ? "+" : "−"}${int(Math.abs(c.net_subs))} this period`} hint="The channel's subscriber count as of the last import" />
        <Kpi label="New subscribers" loading={summary.isLoading} value={c && `${c.net_subs > 0 ? "+" : c.net_subs < 0 ? "−" : ""}${int(Math.abs(c.net_subs))}`} change={s?.change?.net_subs}
          foot={c ? `${int(c.subs_gained)} gained · ${int(c.subs_lost)} lost` : undefined} hint="Gained minus lost in this period" />
        <Kpi label="Views" loading={summary.isLoading} value={c && int(c.views)} change={s?.change?.views} foot={prevLabel} />
        <Kpi label="Watch time" loading={summary.isLoading} value={c && `${int(Math.round(c.watch_hours))} h`} change={s?.change?.watch_hours} />
        <Kpi label="Revenue" loading={summary.isLoading} value={c && (revenueOn ? money$(c.revenue_cents) : "—")} change={revenueOn ? s?.change?.revenue_cents : undefined}
          foot={c && !revenueOn ? "Not available for this channel" : undefined} hint="Estimated earnings YouTube reports for the channel. Final figures can change for a few weeks." />
      </div>
      </KpiEmpty.Provider>

      {s && ch && (
        <p className="faint" style={{ fontSize: 12.5 }}>
          {s.data_through ? <>Data through {dateLong(s.data_through)}. YouTube reports analytics a few days behind, so the most recent days can be missing or low. </> : "No analytics have been imported yet. "}
          {!revenueOn && <>Revenue isn't shown: YouTube only shares it for channels in the YouTube Partner Program, and only when you allowed it while connecting. Reconnect from Integrations if that has changed.</>}
        </p>
      )}

      <div className="grid g2">
        <ChartCard ws={ws} id="yt-subs" title="Subscribers" sub={series.data?.subscribers_estimated ? "Worked back from today's count, so earlier days are estimates" : "Total subscribers over time"} types={["line", "area", "bar"]} defaults={{ type: "line" }}
          series={[{ key: "subscribers", label: "Subscribers" }]} extra={<IntervalSeg value={interval} onChange={setInterval_} />}
          status={{ loading: !ready || series.isLoading, error: series.error, onRetry: () => series.refetch(), empty: noData || !points.length, emptyTitle: noData ? "No channel yet" : "No data in this period", emptyText: noData ? "Connect YouTube to see your channel here." : "Try a wider date range." }}>
          {(st) => <SeriesChart ariaLabel="Subscribers over time" data={points} xKey="period_start" xFmt={x} tipFmt={dateLong} fmt={(v) => compactInt(v)} series={[{ key: "subscribers", label: "Subscribers" }]} settings={st} fitY />}
        </ChartCard>

        <ChartCard ws={ws} id="yt-gain" title="Gained and lost" sub={`${INTERVAL_LABEL[interval]} subscribers`} types={["stacked", "bar", "line"]} defaults={{ type: "bar" }}
          series={[{ key: "subs_gained", label: "Gained", color: "#34d399" }, { key: "subs_lost", label: "Lost", color: "#f87171" }]}
          status={{ loading: !ready || series.isLoading, error: series.error, onRetry: () => series.refetch(), empty: noData || !points.length, emptyTitle: noData ? "No channel yet" : "No data in this period" }}>
          {(st) => <SeriesChart ariaLabel="Subscribers gained and lost" data={points} xKey="period_start" xFmt={x} tipFmt={dateLong} fmt={int} series={[{ key: "subs_gained", label: "Gained", color: "#34d399" }, { key: "subs_lost", label: "Lost", color: "#f87171" }]} settings={st} />}
        </ChartCard>
      </div>

      <div className="grid g11">
        <ChartCard ws={ws} id="yt-views" title="Views and watch time" sub={`${INTERVAL_LABEL[interval]}`} types={["area", "line", "bar"]} defaults={{ type: "area", hidden: ["watch_hours"] }}
          series={[{ key: "views", label: "Views" }, { key: "watch_hours", label: "Watch hours", color: "#38bdf8" }]}
          status={{ loading: !ready || series.isLoading, error: series.error, onRetry: () => series.refetch(), empty: noData || !points.length, emptyTitle: noData ? "No channel yet" : "No data in this period" }}>
          {(st) => <SeriesChart ariaLabel="Views and watch hours" data={points} xKey="period_start" xFmt={x} tipFmt={dateLong} fmt={(v) => compactInt(v)} series={[{ key: "views", label: "Views" }, { key: "watch_hours", label: "Watch hours", color: "#38bdf8" }]} settings={st} />}
        </ChartCard>

        <ChartCard ws={ws} id="yt-revenue" title="Revenue" sub={revenueOn ? `${INTERVAL_LABEL[interval]} estimated earnings` : "Estimated earnings"} types={["bar", "area", "line"]} defaults={{ type: "bar" }}
          series={[{ key: "revenue_cents", label: "Revenue" }]}
          status={{ loading: !ready || series.isLoading, error: series.error, onRetry: () => series.refetch(), empty: noData || !revenueOn || !points.length, emptyTitle: noData ? "No channel yet" : !revenueOn ? "No revenue data" : "No data in this period", emptyText: !noData && !revenueOn ? "YouTube didn't share earnings for this channel. It needs to be in the YouTube Partner Program, and you need to allow revenue access when connecting." : undefined }}>
          {(st) => <SeriesChart ariaLabel="Channel revenue" data={points} xKey="period_start" xFmt={x} tipFmt={dateLong} fmt={(v) => money(v, ch?.currency ?? "usd", { compact: true })} series={[{ key: "revenue_cents", label: "Revenue" }]} settings={st} />}
        </ChartCard>
      </div>
      <p className="faint" style={{ fontSize: 12 }}>Dates are UTC · figures are what YouTube Analytics reports for the channel.</p>
    </div>
  );
}

function ChannelHeader({ ch }: { ch: NonNullable<import("../../api/types").ChannelSummary["channel"]> }) {
  const [broken, setBroken] = useState(false);
  return (
    <Card>
      <div className="row wrap conn-head">
        {ch.thumbnail_url && !broken
          ? <img className="yt-thumb" src={ch.thumbnail_url} alt="" width={56} height={56} referrerPolicy="no-referrer" onError={() => setBroken(true)} />
          : <span className="yt-thumb fallback" aria-hidden="true">{ch.title[0]?.toUpperCase()}</span>}
        <div className="grow">
          <div className="row wrap"><h3>{ch.title}</h3>{ch.handle && <Badge plain>{ch.handle.startsWith("@") ? ch.handle : `@${ch.handle}`}</Badge>}</div>
          <div className="faint conn-sub">
            <span>{ch.subscribers_hidden ? "Subscriber count hidden" : `${int(ch.subscribers)} subscribers`}</span>
            <span>{int(ch.total_views)} views in total</span>
            <span>{int(ch.videos)} videos</span>
            {ch.stats_at && <span>as of {timeAgo(ch.stats_at)}</span>}
          </div>
        </div>
      </div>
    </Card>
  );
}
