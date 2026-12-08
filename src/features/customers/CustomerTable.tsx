import { useEffect, useState } from "react";
import { fetchCustomersPage, useCustomers, type CustomerListParams } from "../../api/hooks";
import type { CurrencyOut } from "../../api/schema-aliases";
import { Avatar, Button, Card, EmptyState, ErrorState, Skeleton, StatusBadge } from "../../components/ui";
import { IconArrowDown, IconArrowUp, IconSearch } from "../../components/icons";
import { dateLong, int, money, timeAgo } from "../../lib/format";
import { CustomerDrawer } from "./CustomerDrawer";
import { ExportCsv } from "../../components/ExportCsv";
import { csvName } from "../../lib/csv";
import { CUSTOMER_COLUMNS } from "../../lib/exports";

const PAGE = 25;
const COLS: { key: string; label: string; sort?: string; right?: boolean }[] = [
  { key: "name", label: "Customer", sort: "name" }, { key: "id", label: "Customer ID" },
  { key: "first", label: "First purchase", sort: "first_purchase" }, { key: "spend", label: "Lifetime spend", sort: "spend", right: true },
  { key: "n", label: "Purchases", sort: "purchases", right: true }, { key: "status", label: "Subscription" }, { key: "last", label: "Last activity", sort: "last_activity" },
];

export function CustomerTable({ ws, currency, currencies, noData }: { ws: string; currency?: string; currencies?: CurrencyOut[]; noData: boolean }) {
  const [q, setQ] = useState(""); const [dq, setDq] = useState("");
  const [status, setStatus] = useState(""); const [inactive, setInactive] = useState("");
  const [sort, setSort] = useState("created"); const [order, setOrder] = useState<"asc" | "desc">("desc");
  const [page, setPage] = useState(0); const [open, setOpen] = useState<string | null>(null);
  useEffect(() => { const t = setTimeout(() => { setDq(q.trim()); setPage(0); }, 300); return () => clearTimeout(t); }, [q]);

  const params: CustomerListParams = { q: dq || undefined, status: status || undefined, inactive_days: inactive ? Number(inactive) : undefined, sort, order, currency, limit: PAGE, offset: page * PAGE };
  const query = useCustomers(ws, params);
  const d = query.data;
  const pages = d ? Math.max(1, Math.ceil(d.total / PAGE)) : 1;
  const filtered = !!(dq || status || inactive);
  const onSort = (s?: string) => { if (!s) return; if (s === sort) setOrder(order === "asc" ? "desc" : "asc"); else { setSort(s); setOrder(s === "name" ? "asc" : "desc"); } setPage(0); };
  void currencies;

  return (
    <Card title="Customer database" sub={d ? `${int(d.total)} ${filtered ? "matching " : ""}customers` : undefined}
      actions={<div className="row wrap">
        <div className="row" style={{ position: "relative" }}><IconSearch width={14} height={14} style={{ position: "absolute", left: 10, color: "var(--faint)" }} /><input className="input" style={{ paddingLeft: 30, width: 210 }} placeholder="Search name, email or ID" aria-label="Search customers" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        <select className="select" aria-label="Subscription status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(0); }}>
          <option value="">Any status</option><option value="active">Active</option><option value="trialing">Trialing</option><option value="past_due">Past due</option><option value="canceled">Canceled</option><option value="none">No subscription</option>
        </select>
        <select className="select" aria-label="Inactivity" value={inactive} onChange={(e) => { setInactive(e.target.value); setPage(0); }}>
          <option value="">Any activity</option><option value="30">Inactive 30+ days</option><option value="90">Inactive 90+ days</option><option value="180">Inactive 180+ days</option>
        </select>
        <ExportCsv name={csvName("customers", filtered ? "filtered" : undefined)} columns={CUSTOMER_COLUMNS} disabled={noData && !filtered}
          fetchPage={async (cursor) => {
            const offset = cursor ? Number(cursor) : 0;
            const p = await fetchCustomersPage(ws, { ...params, limit: 100, offset });
            const taken = offset + p.items.length;
            return { items: p.items.map((r) => ({ ...r, currency: p.currency })), next: p.items.length > 0 && taken < p.total ? String(taken) : undefined };
          }} />
      </div>} flush>
      {noData && !filtered ? <EmptyState title="No customers yet">Customers appear here after the first import from Stripe or Shopify.</EmptyState>
        : query.isLoading ? <div style={{ padding: 18 }}><Skeleton h={300} /></div>
        : query.isError ? <ErrorState error={query.error} onRetry={() => query.refetch()} />
        : !d?.items.length ? <EmptyState title={filtered ? "No customers match" : "No customers yet"} action={filtered ? <Button size="sm" onClick={() => { setQ(""); setStatus(""); setInactive(""); }}>Clear filters</Button> : undefined}>{filtered ? "Try different search terms or filters." : undefined}</EmptyState>
        : (
          <>
            <div className="table-wrap" style={{ opacity: query.isPlaceholderData ? 0.6 : 1 }}>
              <table className="t">
                <thead><tr>{COLS.map((c) => (
                  <th key={c.key} className={`${c.sort ? "sortable" : ""} ${c.right ? "r" : ""}`} onClick={() => onSort(c.sort)} aria-sort={c.sort && c.sort === sort ? (order === "asc" ? "ascending" : "descending") : undefined}>
                    {c.label}{c.sort === sort && (order === "asc" ? <IconArrowUp width={11} height={11} style={{ marginLeft: 4 }} /> : <IconArrowDown width={11} height={11} style={{ marginLeft: 4 }} />)}
                  </th>))}</tr></thead>
                <tbody>{d.items.map((c) => (
                  <tr key={c.id} className="click" tabIndex={0} onClick={() => setOpen(c.id)} onKeyDown={(e) => e.key === "Enter" && setOpen(c.id)}>
                    <td><div className="row"><Avatar name={c.name} seed={c.email ?? c.id} /><div><div>{c.name ?? c.email ?? "Unnamed"}</div>{c.name && c.email && <div className="faint" style={{ fontSize: 12 }}>{c.email}</div>}</div></div></td>
                    <td className="faint num cell-id" title={c.customer_id}>{c.customer_id}</td>
                    <td className="muted num">{dateLong(c.first_purchase_at)}</td>
                    <td className="r num">{money(c.lifetime_spend_cents, d.currency)}</td>
                    <td className="r num">{int(c.purchase_count)}</td>
                    <td><StatusBadge status={c.subscription_status} /></td>
                    <td className="muted">{c.last_activity_at ? timeAgo(c.last_activity_at) : "—"}</td>
                  </tr>))}</tbody>
              </table>
            </div>
            <div className="row" style={{ padding: "12px 18px", justifyContent: "space-between" }}>
              <span className="faint" style={{ fontSize: 12.5 }}>Spend shown in {d.currency.toUpperCase()} · page {page + 1} of {pages}</span>
              <div className="row"><Button size="sm" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</Button><Button size="sm" disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>Next</Button></div>
            </div>
          </>
        )}
      <CustomerDrawer ws={ws} id={open} onClose={() => setOpen(null)} />
    </Card>
  );
}
