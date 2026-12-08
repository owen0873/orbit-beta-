import { useState } from "react";
import { fetchTransactionsPage, useTransaction, useTransactions } from "../../api/hooks";
import type { Transaction } from "../../api/types";
import type { Filters } from "../../lib/useFilters";
import { Avatar, Badge, Button, Card, Drawer, EmptyState, ErrorState, Segmented, Skeleton, Spinner, StatusBadge } from "../../components/ui";
import { IconSearch } from "../../components/icons";
import { ExportCsv } from "../../components/ExportCsv";
import { csvName } from "../../lib/csv";
import { TRANSACTION_COLUMNS } from "../../lib/exports";
import { dateTime, money, titleCase } from "../../lib/format";

export function TransactionsCard({ ws, filters, currency, noData }: { ws: string; filters: Filters; currency: string; noData: boolean }) {
  const [q, setQ] = useState("");
  const [type, setType] = useState<"all" | "payment" | "refund">("all");
  const [open, setOpen] = useState<string | null>(null);
  const query = useTransactions(ws, filters, { q: q.trim() || undefined, type: type === "all" ? undefined : type });
  const rows: Transaction[] = query.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <Card title="Transactions" sub="Individual payments and refunds in this period"
      actions={<div className="row wrap">
        <Segmented label="Type" value={type} onChange={setType} options={[{ id: "all", label: "All" }, { id: "payment", label: "Payments" }, { id: "refund", label: "Refunds" }]} />
        <div className="row" style={{ position: "relative" }}>
          <IconSearch width={14} height={14} style={{ position: "absolute", left: 10, color: "var(--faint)" }} />
          <input className="input" style={{ paddingLeft: 30, width: 190 }} placeholder="Search customer or ID" aria-label="Search transactions" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <ExportCsv name={csvName("transactions", filters.from, filters.to)} columns={TRANSACTION_COLUMNS} disabled={noData || !rows.length}
          fetchPage={async (cursor) => { const p = await fetchTransactionsPage(ws, filters, { q: q.trim() || undefined, type: type === "all" ? undefined : type }, cursor, 100); return { items: p.items, next: p.next_cursor ?? undefined }; }} />
      </div>} flush>
      {noData ? <EmptyState title="No transactions yet">Connect Stripe or Shopify to see payments here.</EmptyState>
        : query.isLoading ? <div style={{ padding: 18 }}><Skeleton h={240} /></div>
        : query.isError ? <ErrorState error={query.error} onRetry={() => query.refetch()} />
        : !rows.length ? <EmptyState title="No matching transactions">Try a wider date range or clear the search.</EmptyState>
        : (
          <>
            <div className="table-wrap">
              <table className="t">
                <thead><tr><th>Date</th><th>Customer</th><th>Description</th><th>Type</th><th>Status</th><th className="r">Amount</th></tr></thead>
                <tbody>
                  {rows.map((t) => (
                    <tr key={t.id} className="click" tabIndex={0} onClick={() => setOpen(t.id)} onKeyDown={(e) => e.key === "Enter" && setOpen(t.id)}>
                      <td className="muted num">{dateTime(t.occurred_at)}</td>
                      <td><div className="row"><Avatar name={t.customer?.name} seed={t.customer?.email ?? t.id} /><div><div>{t.customer?.name ?? t.customer?.email ?? "Unknown customer"}</div>{t.customer?.name && t.customer.email && <div className="faint" style={{ fontSize: 12 }}>{t.customer.email}</div>}</div></div></td>
                      <td className="muted trunc" style={{ maxWidth: 240 }}>{t.product_name ?? t.description ?? "—"}</td>
                      <td><Badge kind={t.type === "refund" ? "warn" : undefined} plain>{titleCase(t.type)}</Badge></td>
                      <td><StatusBadge status={t.status} /></td>
                      <td className={`r num ${t.type === "refund" ? "neg" : ""}`}>{t.type === "refund" ? "−" : ""}{money(Math.abs(t.amount_cents), t.currency)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="row" style={{ padding: "12px 18px", justifyContent: "space-between" }}>
              <span className="faint" style={{ fontSize: 12.5 }}>Showing {rows.length}{query.hasNextPage ? "+" : ""} · {currency.toUpperCase()}</span>
              {query.hasNextPage && <Button size="sm" onClick={() => query.fetchNextPage()} loading={query.isFetchingNextPage}>Load more</Button>}
            </div>
          </>
        )}
      <TransactionDrawer ws={ws} id={open} onClose={() => setOpen(null)} />
    </Card>
  );
}

function TransactionDrawer({ ws, id, onClose }: { ws: string; id: string | null; onClose: () => void }) {
  const q = useTransaction(ws, id);
  const t = q.data;
  const kv = (k: string, v: React.ReactNode) => <div className="row" style={{ justifyContent: "space-between", padding: "9px 0", borderBottom: "1px solid var(--line)" }}><span className="muted">{k}</span><span className="num" style={{ textAlign: "right" }}>{v}</span></div>;
  return (
    <Drawer open={!!id} onClose={onClose} title={<><h3>Transaction</h3><p className="muted trunc">{t?.external_id}</p></>}>
      {q.isLoading ? <Spinner /> : q.isError ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : t && (
        <>
          <div><div className={`kpi-value num ${t.type === "refund" ? "neg" : ""}`} style={{ fontSize: 34 }}>{t.type === "refund" ? "−" : ""}{money(Math.abs(t.amount_cents), t.currency)}</div><div className="row" style={{ marginTop: 8 }}><StatusBadge status={t.status} /><Badge plain>{titleCase(t.type)}</Badge><Badge plain>{titleCase(t.source)}</Badge></div></div>
          <div>
            {kv("Date", dateTime(t.occurred_at))}
            {kv("Customer", t.customer ? (t.customer.name ?? t.customer.email ?? "—") : "—")}
            {t.customer?.email && kv("Email", t.customer.email)}
            {kv("Product", t.product_name ?? "—")}
            {kv("Plan", t.plan_name ?? "—")}
            {kv("Description", t.description ?? "—")}
            {kv("Subscription", t.subscription_external_id ?? "—")}
            {kv("Provider ID", t.external_id)}
          </div>
          {Object.keys(t.metadata ?? {}).length > 0 && <div><h4 className="muted" style={{ marginBottom: 6 }}>Metadata</h4><pre style={{ margin: 0, background: "var(--panel)", border: "1px solid var(--line)", borderRadius: 10, padding: 12, overflow: "auto", fontSize: 12 }}>{JSON.stringify(t.metadata, null, 2)}</pre></div>}
        </>
      )}
    </Drawer>
  );
}
