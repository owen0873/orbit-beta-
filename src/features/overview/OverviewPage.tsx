import { Link } from "react-router-dom";
import { useBankSummary, useChannelSummary, useCustomerSummary, useDevSummary, useIntegrations, useRevenueSummary, useStoreSummary } from "../../api/hooks";
import type { Integration } from "../../api/types";
import { useWorkspace } from "../../workspace/WorkspaceContext";
import { useFilters, type Filters } from "../../lib/useFilters";
import { canManage } from "../../layout/nav";
import { FilterBar } from "../../components/FilterBar";
import { Banner, Card, EmptyState, ErrorState, Kpi, Skeleton } from "../../components/ui";
import { dateLong, dateShort, int, money, percent, timeAgo } from "../../lib/format";
import { labelOf } from "../integrations/providers";
import { purgeDate } from "../integrations/problems";

/** One headline row per connected source. Each row asks for its own numbers, so a source that isn't connected costs nothing. */
export function OverviewPage() {
  const { workspace } = useWorkspace();
  const ws = workspace.id;
  const demo = !!workspace.is_demo;
  const { filters, set } = useFilters();
  const integrations = useIntegrations(ws);
  const live = (integrations.data ?? []).filter((i) => i.status !== "disconnected");
  const has = (...providers: string[]) => demo || live.some((i) => providers.includes(i.provider));
  const broken = live.filter((i) => i.status === "error");
  const importing = live.some((i) => i.status === "connected" && (i.syncing || i.needs_continue));
  const nothing = integrations.isSuccess && !demo && live.length === 0;
  const synced = live.map((i) => i.last_synced_at).filter((d): d is string => !!d).sort().pop();

  return (
    <div className="page">
      <div className="page-head">
        <div className="grow"><h1>Overview</h1><p>The headline numbers from everything you've connected, in one place.</p></div>
        {synced && <span className="muted" style={{ fontSize: 13 }}>Last sync {timeAgo(synced)}</span>}
      </div>
      <FilterBar filters={filters} set={set} />

      {broken.length > 0 && <Attention broken={broken} ws={ws} />}
      {importing && <Banner kind="info">BLOOM is still importing from {live.filter((i) => i.syncing || i.needs_continue).map((i) => labelOf(i.provider)).join(", ")}. These numbers fill in as it goes.</Banner>}

      {integrations.isLoading ? <Skeleton h={260} /> : integrations.isError ? <Card><ErrorState error={integrations.error} onRetry={() => integrations.refetch()} /></Card> : nothing ? (
        <Card>
          <EmptyState title="Connect your first service" action={<Link className="btn primary" to={`/${ws}/integrations`}>Go to Integrations</Link>}>
            Link Stripe, Shopify, GitHub, YouTube or a bank account and this page fills with your numbers. Every connection is read-only.
          </EmptyState>
        </Card>
      ) : (
        <>
          {has("stripe", "shopify") && <RevenueRow ws={ws} f={filters} />}
          {has("stripe", "shopify") && <CustomersRow ws={ws} f={filters} />}
          {has("shopify") && <StoreRow ws={ws} f={filters} />}
          {has("youtube") && <YouTubeRow ws={ws} f={filters} />}
          {has("github") && <DevRow ws={ws} f={filters} />}
          {canManage(workspace.role) && has("barclays") && <BankRow ws={ws} f={filters} />}
        </>
      )}
    </div>
  );
}

function Attention({ broken, ws }: { broken: Integration[]; ws: string }) {
  return (
    <Banner kind="bad" action={<Link className="btn sm" to={`/${ws}/integrations`}>Open integrations</Link>}>
      <b>{broken.length === 1 ? "A connection needs attention." : `${broken.length} connections need attention.`}</b>{" "}
      {broken.map((i) => {
        const purge = purgeDate(i);
        return <span key={i.id}>{labelOf(i.provider)}{i.display_name ? ` (${i.display_name})` : ""}: {i.last_error ?? "BLOOM can't reach it any more."}{purge ? ` Reconnect by ${dateLong(purge.toISOString())} or the imported YouTube data is deleted.` : ""} </span>;
      })}
    </Banner>
  );
}

function Row({ title, to, note, children }: { title: string; to: string; note?: string; children: React.ReactNode }) {
  return (
    <section className="stack" style={{ gap: 10 }} aria-label={title}>
      <div className="row wrap">
        <h3 style={{ margin: 0 }}>{title}</h3>
        {note && <span className="faint" style={{ fontSize: 12.5 }}>{note}</span>}
        <Link className="btn sm ghost right" to={to}>Open {title.toLowerCase()}</Link>
      </div>
      {children}
    </section>
  );
}
const vs = (c: { start: string; end: string } | null | undefined) => (c ? `vs ${dateShort(c.start)} – ${dateShort(c.end)}` : undefined);

function RevenueRow({ ws, f }: { ws: string; f: Filters }) {
  const q = useRevenueSummary(ws, f);
  const s = q.data;
  const cur = s?.currency ?? f.currency ?? "usd";
  return (
    <Row title="Revenue" to={`/${ws}/revenue`}>
      {q.isError ? <Card><ErrorState error={q.error} onRetry={() => q.refetch()} compact /></Card> : (
        <div className="grid kpis">
          <Kpi accent label="Net revenue" loading={q.isLoading} value={s && money(s.current.net_revenue, cur)} change={s?.change?.net_revenue} foot={vs(s?.comparison)} hint="Successful payments minus refunds, by date" />
          <Kpi label="MRR" loading={q.isLoading} value={s && money(s.mrr.mrr_cents, cur)} foot={s && `${int(s.mrr.active_subscriptions)} active subscriptions`} hint="Monthly recurring revenue from active subscriptions" />
          <Kpi label="Net profit" loading={q.isLoading} value={s && (s.current.net_profit == null ? "—" : money(s.current.net_profit, cur))} change={s?.change?.net_profit} foot="Net revenue − expenses" />
          <Kpi label="Revenue / customer" loading={q.isLoading} value={s && money(s.current.avg_revenue_per_customer, cur)} foot={s && `${int(s.current.paying_customers)} paying customers`} />
        </div>
      )}
    </Row>
  );
}

function CustomersRow({ ws, f }: { ws: string; f: Filters }) {
  const q = useCustomerSummary(ws, f);
  const s = q.data;
  return (
    <Row title="Customers" to={`/${ws}/customers`}>
      {q.isError ? <Card><ErrorState error={q.error} onRetry={() => q.refetch()} compact /></Card> : (
        <div className="grid kpis">
          <Kpi accent label="Total customers" loading={q.isLoading} value={s && int(s.current.total_customers)} change={s?.change?.total_customers} foot={vs(s?.comparison)} />
          <Kpi label="New customers" loading={q.isLoading} value={s && int(s.current.new_customers)} change={s?.change?.new_customers} foot="First purchase in range" />
          <Kpi label="Active customers" loading={q.isLoading} value={s && int(s.current.active_customers)} change={s?.change?.active_customers} foot="Paid in the range" />
          <Kpi label="Churned" loading={q.isLoading} value={s && int(s.current.churned_customers)} foot={s && `Churn ${percent(s.current.churn_rate_pct)}`} />
        </div>
      )}
    </Row>
  );
}

function StoreRow({ ws, f }: { ws: string; f: Filters }) {
  const q = useStoreSummary(ws, f);
  const s = q.data;
  const c = s?.current;
  const cur = s?.currency ?? f.currency ?? "usd";
  const m = (v: number | null | undefined) => (v == null ? "—" : money(v, cur));
  return (
    <Row title="Store" to={`/${ws}/store`}>
      {q.isError ? <Card><ErrorState error={q.error} onRetry={() => q.refetch()} compact /></Card> : (
        <div className="grid kpis">
          <Kpi accent label="Net sales" loading={q.isLoading} value={c && m(c.net_sales)} change={s?.change?.net_sales} foot={vs(s?.comparison)} />
          <Kpi label="Orders" loading={q.isLoading} value={c && int(c.orders)} change={s?.change?.orders} />
          <Kpi label="Average order" loading={q.isLoading} value={c && m(c.avg_order_value)} change={s?.change?.avg_order_value} />
          <Kpi label="Refunds" loading={q.isLoading} value={c && m(c.refunds)} change={s?.change?.refunds} invert foot={c && `${int(c.refunded_orders)} order${c.refunded_orders === 1 ? "" : "s"} refunded`} />
        </div>
      )}
    </Row>
  );
}

function YouTubeRow({ ws, f }: { ws: string; f: Filters }) {
  const q = useChannelSummary(ws, f);
  const s = q.data;
  const ch = s?.channel ?? null;
  const c = s?.current ?? null;
  const sign = (n: number) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${int(Math.abs(n))}`;
  return (
    <Row title="YouTube" to={`/${ws}/youtube`} note={ch?.title ?? undefined}>
      {q.isError ? <Card><ErrorState error={q.error} onRetry={() => q.refetch()} compact /></Card> : (
        <div className="grid kpis">
          <Kpi accent label="Subscribers" loading={q.isLoading} value={ch && (ch.subscribers_hidden ? "Hidden" : int(ch.subscribers))} foot={c && !ch?.subscribers_hidden ? `${sign(c.net_subs)} this period` : undefined} />
          <Kpi label="Views" loading={q.isLoading} value={c && int(c.views)} change={s?.change?.views} foot={vs(s?.comparison)} />
          <Kpi label="Watch time" loading={q.isLoading} value={c && `${int(Math.round(c.watch_hours))} h`} change={s?.change?.watch_hours} />
          <Kpi label="Revenue" loading={q.isLoading} value={c && (ch?.revenue_enabled && c.revenue_cents != null ? money(c.revenue_cents, ch.currency ?? "usd") : "—")} change={ch?.revenue_enabled ? s?.change?.revenue_cents : undefined} foot={ch && !ch.revenue_enabled ? "Not available for this channel" : undefined} />
        </div>
      )}
    </Row>
  );
}

function DevRow({ ws, f }: { ws: string; f: Filters }) {
  const q = useDevSummary(ws, f);
  const s = q.data;
  const c = s?.current;
  return (
    <Row title="Development" to={`/${ws}/development/deployments`}>
      {q.isError ? <Card><ErrorState error={q.error} onRetry={() => q.refetch()} compact /></Card> : (
        <div className="grid kpis">
          <Kpi accent label="Deployments" loading={q.isLoading} value={c && int(c.deployments)} change={s?.change?.deployments} foot={vs(s?.comparison)} />
          <Kpi label="Success rate" loading={q.isLoading} value={c && percent(c.deploy_success_rate_pct)} hint="Successful deploys out of the ones that finished" />
          <Kpi label="Failed" loading={q.isLoading} value={c && int(c.failed_deployments)} change={s?.change?.failed_deployments} invert />
          <Kpi label="Last deploy" loading={q.isLoading} value={c && (c.last_deploy_at ? timeAgo(c.last_deploy_at) : "—")} foot={c?.last_deploy_at ? dateLong(c.last_deploy_at) : "None in this period"} />
        </div>
      )}
    </Row>
  );
}

function BankRow({ ws, f }: { ws: string; f: Filters }) {
  const q = useBankSummary(ws, f);
  const s = q.data;
  const cur = (f.currency ?? s?.balances[0]?.currency ?? s?.flow[0]?.currency ?? s?.accounts[0]?.currency ?? "gbp").toLowerCase();
  const bal = s?.balances.find((b) => b.currency === cur);
  const flow = s?.flow.find((b) => b.currency === cur);
  const m = (v: number | null | undefined) => (v == null ? "—" : money(v, cur));
  return (
    <Row title="Banking" to={`/${ws}/banking`} note="Visible to owners and admins only">
      {q.isError ? <Card><ErrorState error={q.error} onRetry={() => q.refetch()} compact /></Card> : (
        <div className="grid kpis">
          <Kpi accent label="Balance" loading={q.isLoading} value={s && m(bal?.balance_cents)} foot={bal && `${int(bal.accounts)} account${bal.accounts === 1 ? "" : "s"}`} />
          <Kpi label="Money in" loading={q.isLoading} value={s && m(flow?.money_in_cents ?? 0)} foot={flow && `${int(flow.transactions)} transactions`} />
          <Kpi label="Money out" loading={q.isLoading} value={s && m(flow?.money_out_cents ?? 0)} />
          <Kpi label="Net" loading={q.isLoading} value={s && <span style={{ whiteSpace: "nowrap" }}>{`${(flow?.net_cents ?? 0) > 0 ? "+" : ""}${m(flow?.net_cents ?? 0)}`}</span>} foot="Money in − money out" />
        </div>
      )}
    </Row>
  );
}
