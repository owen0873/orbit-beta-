import { useMemo, useState } from "react";
import { useWorkspace } from "../../workspace/WorkspaceContext";
import { useFilters } from "../../lib/useFilters";
import { useDebounced } from "../../lib/useDebounced";
import { fetchStoreOrdersPage, useStoreOrders, useStoreProducts, useStoreSeries, useStoreSummary, type ProductListParams } from "../../api/hooks";
import type { StoreOrder } from "../../api/types";
import { FilterBar } from "../../components/FilterBar";
import { IntervalSeg, axisLabel, useInterval, INTERVAL_LABEL } from "../../components/IntervalSeg";
import { SearchBox } from "../../components/SearchBox";
import { ProviderBanner, sentence } from "../../components/Status";
import { Badge, Button, Card, EmptyState, ErrorState, Kpi, KpiEmpty, Segmented, Skeleton } from "../../components/ui";
import { ChartCard, PartsChart, SeriesChart } from "../../components/charts";
import { dateLong, dateShort, dateTime, int, money } from "../../lib/format";
import { ExportCsv } from "../../components/ExportCsv";
import { csvName } from "../../lib/csv";
import { STORE_ORDER_COLUMNS } from "../../lib/exports";

const PAGE = 15;
const ORDER_STATUS = ["paid", "pending", "authorized", "partially_paid", "partially_refunded", "refunded", "voided", "cancelled", "unfulfilled", "fulfilled"] as const;

export function StorePage() {
  const { workspace } = useWorkspace();
  const ws = workspace.id;
  const { filters, set, interval: auto } = useFilters();
  const [interval, setInterval_] = useInterval(auto);

  const summary = useStoreSummary(ws, filters);
  const s = summary.data;
  const cur = s?.currency ?? filters.currency ?? "usd";
  // Fix the chosen currency for every sibling query so they can't disagree with the headline numbers.
  const f = useMemo(() => ({ ...filters, currency: s?.currency ?? filters.currency }), [filters, s?.currency]);
  const ready = !!s;
  const series = useStoreSeries(ws, f, interval, ready);
  const noData = !!s && !s.is_demo && !s.has_orders;
  const prevLabel = s?.comparison ? `vs ${dateShort(s.comparison.start)} – ${dateShort(s.comparison.end)}` : undefined;
  const cur$ = (v: number | null | undefined) => (v == null ? "—" : money(v, cur));
  const points = series.data?.points ?? [];
  const x = axisLabel(interval);
  const c = s?.current;

  return (
    <div className="page">
      <div className="page-head">
        <div className="grow"><h1>Store</h1><p>Orders, customers, products and sales from your Shopify store.</p></div>
        <Button size="sm" onClick={() => { void summary.refetch(); void series.refetch(); }} loading={summary.isFetching}>Refresh</Button>
      </div>
      <FilterBar filters={filters} set={set} currencies={s?.available_currencies.map((currency) => ({ currency, net_revenue_cents: 0 }))} />

      <ProviderBanner provider="shopify" status={s?.status} isDemo={s?.is_demo} hasData={s?.has_orders} />
      {summary.isError && <Card><ErrorState error={summary.error} onRetry={() => summary.refetch()} /></Card>}

      <KpiEmpty.Provider value={noData}>
      <div className="grid kpis">
        <Kpi accent label="Net sales" loading={summary.isLoading} value={c && cur$(c.net_sales)} change={s?.change?.net_sales} foot={prevLabel} hint="Order totals, including tax and shipping, minus refunds. Cancelled orders are left out." />
        <Kpi label="Orders" loading={summary.isLoading} value={c && int(c.orders)} change={s?.change?.orders} foot={c && c.cancelled_orders > 0 ? `${int(c.cancelled_orders)} cancelled (not counted)` : undefined} />
        <Kpi label="Average order" loading={summary.isLoading} value={c && cur$(c.avg_order_value)} change={s?.change?.avg_order_value} hint="Order totals divided by orders" />
        <Kpi label="Customers" loading={summary.isLoading} value={c && int(c.customers)} change={s?.change?.customers} foot={c && `${int(c.new_customers)} new · ${int(c.returning_customers)} returning`} hint="People who ordered in this period. A guest checkout counts by email address." />
        <Kpi label="Units sold" loading={summary.isLoading} value={c && int(c.units)} change={s?.change?.units} />
        <Kpi label="Refunds" loading={summary.isLoading} value={c && cur$(c.refunds)} change={s?.change?.refunds} invert foot={c && `${int(c.refunded_orders)} order${c.refunded_orders === 1 ? "" : "s"} refunded`} />
      </div>
      </KpiEmpty.Provider>

      <div className="grid g2">
        <ChartCard ws={ws} id="store-sales" title="Sales over time" sub={`${INTERVAL_LABEL[interval]} sales`} types={["area", "line", "bar"]} defaults={{ type: "area", hidden: ["gross_sales", "refunds"] }}
          series={[{ key: "net_sales", label: "Net sales" }, { key: "gross_sales", label: "Order totals" }, { key: "refunds", label: "Refunds", color: "#f87171" }]}
          extra={<IntervalSeg value={interval} onChange={setInterval_} />}
          status={{ loading: !ready || series.isLoading, error: series.error, onRetry: () => series.refetch(), empty: noData || !points.length, emptyTitle: noData ? "No orders yet" : "No orders in this period", emptyText: noData ? "Connect Shopify to see sales here." : "Try a wider date range." }}>
          {(st) => <SeriesChart ariaLabel="Sales over time" data={points} xKey="period_start" xFmt={x} tipFmt={dateLong} fmt={(v) => money(v, cur, { compact: true })}
            series={[{ key: "net_sales", label: "Net sales" }, { key: "gross_sales", label: "Order totals" }, { key: "refunds", label: "Refunds", color: "#f87171" }]} settings={st} />}
        </ChartCard>

        <ChartCard ws={ws} id="store-customers" title="New and returning" sub="Customers who ordered in this period" types={["donut", "hbar"]} parts={["New", "Returning"]}
          status={{ loading: !ready, empty: noData || !c || c.customers === 0, emptyTitle: "No customers in this period", emptyText: noData ? "Connect Shopify to see customers here." : undefined }}>
          {(st) => <PartsChart ariaLabel="New and returning customers" rows={[{ label: "New", value: c?.new_customers ?? 0 }, { label: "Returning", value: c?.returning_customers ?? 0 }]} fmt={int} settings={st}
            centerLabel={<div><div className="faint" style={{ fontSize: 12 }}>Customers</div><div className="kpi-value num" style={{ fontSize: 22 }}>{int(c?.customers ?? 0)}</div></div>} />}
        </ChartCard>
      </div>

      <div className="grid g11">
        <ChartCard ws={ws} id="store-orders" title="Orders over time" sub={`${INTERVAL_LABEL[interval]} orders and units`} types={["bar", "line", "area"]} defaults={{ type: "bar", hidden: ["units"] }}
          series={[{ key: "orders", label: "Orders" }, { key: "units", label: "Units", color: "#38bdf8" }]}
          status={{ loading: !ready || series.isLoading, error: series.error, onRetry: () => series.refetch(), empty: noData || !points.length, emptyTitle: noData ? "No orders yet" : "No orders in this period" }}>
          {(st) => <SeriesChart ariaLabel="Orders over time" data={points} xKey="period_start" xFmt={x} tipFmt={dateLong} fmt={int} series={[{ key: "orders", label: "Orders" }, { key: "units", label: "Units", color: "#38bdf8" }]} settings={st} />}
        </ChartCard>
        <Card title="Where the money went" sub="This period, with the comparison period beside it">
          {!c ? <Skeleton h={180} /> : (
            <div className="table-wrap"><table className="t compact">
              <thead><tr><th>&nbsp;</th><th className="r">This period</th>{s?.previous && <th className="r">Before</th>}</tr></thead>
              <tbody>
                {([
                  ["Order totals", "gross_sales", false], ["Refunds", "refunds", true], ["Net sales", "net_sales", false],
                  ["Of the totals: tax", "taxes", false], ["Of the totals: shipping", "shipping", false], ["Discounts already taken off", "discounts", false],
                ] as const).map(([label, key, minus]) => (
                  <tr key={key}><td className={key === "net_sales" ? "" : "muted"}><b style={{ fontWeight: key === "net_sales" ? 600 : 400 }}>{label}</b></td>
                    <td className="r num">{minus && c[key] ? "−" : ""}{cur$(c[key])}</td>
                    {s?.previous && <td className="r num muted">{minus && s.previous[key] ? "−" : ""}{cur$(s.previous[key])}</td>}</tr>
                ))}
              </tbody>
            </table></div>
          )}
        </Card>
      </div>

      <ProductsCard ws={ws} f={f} cur={cur} ready={ready} noData={noData} catalog={s?.catalog ?? null} />
      <OrdersCard ws={ws} f={f} ready={ready} noData={noData} />
      <p className="faint" style={{ fontSize: 12 }}>Dates are UTC · amounts in {cur.toUpperCase()} · currencies are never combined · cancelled and test orders are left out.</p>
    </div>
  );
}

function ProductsCard({ ws, f, cur, ready, noData, catalog }: { ws: string; f: ReturnType<typeof useFilters>["filters"]; cur: string; ready: boolean; noData: boolean; catalog: { products: number; active: number; out_of_stock: number } | null }) {
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<ProductListParams["sort"]>("revenue");
  const [offset, setOffset] = useState(0);
  const dq = useDebounced(q.trim(), 300);
  const query = useStoreProducts(ws, f, { q: dq || undefined, sort, limit: PAGE, offset }, ready);
  const d = query.data;
  const rows = d?.items ?? [];
  return (
    <Card title="Products" sub={catalog ? `${int(catalog.products)} in your catalogue · ${int(catalog.active)} active${catalog.out_of_stock ? ` · ${int(catalog.out_of_stock)} out of stock` : ""}` : "What each product sold in this period"}
      actions={<div className="row wrap">
        <Segmented label="Sort by" value={sort} onChange={(v) => { setSort(v); setOffset(0); }} options={[{ id: "revenue", label: "Revenue" }, { id: "units", label: "Units" }, { id: "inventory", label: "Stock" }, { id: "title", label: "Name" }]} />
        <SearchBox value={q} onChange={(v) => { setQ(v); setOffset(0); }} label="Search products" placeholder="Search products" />
      </div>} flush>
      {noData ? <EmptyState title="No products yet">Connect Shopify to see your catalogue and what sells.</EmptyState>
        : !ready || query.isLoading ? <div style={{ padding: 18 }}><Skeleton h={240} /></div>
        : query.isError ? <ErrorState error={query.error} onRetry={() => query.refetch()} />
        : !rows.length ? <EmptyState title="No matching products">Clear the search to see everything.</EmptyState>
        : (
          <>
            <div className="table-wrap"><table className="t">
              <thead><tr><th>Product</th><th>Status</th><th className="r">In stock</th><th className="r">Units sold</th><th className="r">Orders</th><th className="r">Revenue</th></tr></thead>
              <tbody>{rows.map((p, n) => (
                <tr key={p.id ?? `x-${n}`}>
                  <td><div className="trunc" style={{ maxWidth: 320 }} title={p.title}>{p.title}</div>{(p.vendor || p.product_type) && <div className="faint" style={{ fontSize: 12 }}>{[p.vendor, p.product_type].filter(Boolean).join(" · ")}</div>}</td>
                  <td>{p.status ? <Badge kind={p.status.toUpperCase() === "ACTIVE" ? "pos" : undefined} plain>{sentence(p.status)}</Badge> : <Badge plain>Deleted</Badge>}</td>
                  <td className={`r num ${p.inventory != null && p.inventory <= 0 && p.status?.toUpperCase() === "ACTIVE" ? "neg" : ""}`}>{p.inventory == null ? "—" : int(p.inventory)}</td>
                  <td className="r num">{int(p.units)}{p.refunded_units > 0 && <span className="faint"> ({int(p.refunded_units)} returned)</span>}</td>
                  <td className="r num">{int(p.orders)}</td>
                  <td className="r num">{money(p.revenue_cents, cur)}</td>
                </tr>))}</tbody>
            </table></div>
            <div className="row" style={{ padding: "12px 18px", justifyContent: "space-between" }}>
              <span className="faint" style={{ fontSize: 12.5 }}>{int(offset + 1)}–{int(offset + rows.length)} of {int(d?.total ?? 0)} · {cur.toUpperCase()} · revenue is after refunds</span>
              <div className="row">
                <Button size="sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>Previous</Button>
                <Button size="sm" disabled={offset + PAGE >= (d?.total ?? 0)} onClick={() => setOffset(offset + PAGE)}>Next</Button>
              </div>
            </div>
          </>
        )}
    </Card>
  );
}

const PAY: Record<string, "pos" | "warn" | "neg" | undefined> = { paid: "pos", pending: "warn", authorized: "warn", partially_paid: "warn", partially_refunded: "warn", refunded: "warn", voided: "neg" };
const SHIP: Record<string, "pos" | "warn" | undefined> = { fulfilled: "pos", partial: "warn", partially_fulfilled: "warn" };

function OrderRow({ o }: { o: StoreOrder }) {
  const pay = (o.financial_status ?? "").toLowerCase();
  const ship = (o.fulfillment_status ?? "unfulfilled").toLowerCase();
  const who = o.customer?.name ?? o.customer?.email ?? "Guest";
  return (
    <tr>
      <td className="num"><b style={{ fontWeight: 600 }}>{o.order_number}</b></td>
      <td className="muted num">{dateTime(o.occurred_at)}</td>
      <td><div className="trunc" style={{ maxWidth: 220 }} title={who}>{who}</div>{o.customer?.name && o.customer.email && <div className="faint trunc" style={{ fontSize: 12, maxWidth: 220 }}>{o.customer.email}</div>}</td>
      <td className="r num">{int(o.item_count)}</td>
      <td>{o.is_cancelled ? <Badge kind="neg">Cancelled</Badge> : pay ? <Badge kind={PAY[pay]}>{sentence(pay)}</Badge> : <Badge plain>—</Badge>}</td>
      <td><Badge kind={SHIP[ship]} plain>{sentence(ship)}</Badge></td>
      <td className="r num">{money(o.total_cents, o.currency)}{o.refunded_cents > 0 && <div className="neg" style={{ fontSize: 12 }}>−{money(o.refunded_cents, o.currency)} refunded</div>}</td>
    </tr>
  );
}

function OrdersCard({ ws, f, ready, noData }: { ws: string; f: ReturnType<typeof useFilters>["filters"]; ready: boolean; noData: boolean }) {
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const dq = useDebounced(q.trim(), 300);
  const query = useStoreOrders(ws, f, { q: dq || undefined, status: status || undefined }, ready);
  const rows = query.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <Card title="Orders" sub="Every order in this period, newest first"
      actions={<div className="row wrap">
        <label className="sr-only" htmlFor="o-status">Order status</label>
        <select id="o-status" className="select" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">All orders</option>
          {ORDER_STATUS.map((v) => <option key={v} value={v}>{sentence(v)}</option>)}
        </select>
        <SearchBox value={q} onChange={setQ} label="Search orders" placeholder="Order or customer" width={210} />
        <ExportCsv name={csvName("store-orders", f.from, f.to)} columns={STORE_ORDER_COLUMNS} disabled={noData || !ready || !rows.length}
          fetchPage={async (cursor) => { const p = await fetchStoreOrdersPage(ws, f, { q: dq || undefined, status: status || undefined }, cursor, 100); return { items: p.items, next: p.next_cursor ?? undefined }; }} />
      </div>} flush>
      {noData ? <EmptyState title="No orders yet">Connect Shopify to see orders here.</EmptyState>
        : !ready || query.isLoading ? <div style={{ padding: 18 }}><Skeleton h={240} /></div>
        : query.isError ? <ErrorState error={query.error} onRetry={() => query.refetch()} />
        : !rows.length ? <EmptyState title="No matching orders">Try a wider date range or clear the filters.</EmptyState>
        : (
          <>
            <div className="table-wrap"><table className="t">
              <thead><tr><th>Order</th><th>Date</th><th>Customer</th><th className="r">Items</th><th>Payment</th><th>Fulfilment</th><th className="r">Total</th></tr></thead>
              <tbody>{rows.map((o) => <OrderRow key={o.id} o={o} />)}</tbody>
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
