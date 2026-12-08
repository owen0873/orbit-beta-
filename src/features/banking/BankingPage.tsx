import { useMemo, useState } from "react";
import { useWorkspace } from "../../workspace/WorkspaceContext";
import { useFilters } from "../../lib/useFilters";
import { useDebounced } from "../../lib/useDebounced";
import { useBankSeries, useBankSummary, fetchBankTransactionsPage, useBankTransactions } from "../../api/hooks";
import type { BankAccount, BankTransaction } from "../../api/types";
import { FilterBar } from "../../components/FilterBar";
import { INTERVAL_LABEL, IntervalSeg, axisLabel, useInterval } from "../../components/IntervalSeg";
import { SearchBox } from "../../components/SearchBox";
import { ProviderBanner, sentence } from "../../components/Status";
import { Badge, Button, Card, EmptyState, ErrorState, Kpi, KpiEmpty, Skeleton } from "../../components/ui";
import { ChartCard, SeriesChart } from "../../components/charts";
import { canManage } from "../../layout/nav";
import { dateLong, int, money, timeAgo } from "../../lib/format";
import { ExportCsv } from "../../components/ExportCsv";
import { csvName } from "../../lib/csv";
import { BANK_COLUMNS } from "../../lib/exports";

/** Bank data is the most private thing BLOOM holds, so only owners and admins get this page (the database enforces it too). */
export function BankingPage() {
  const { workspace } = useWorkspace();
  const allowed = canManage(workspace.role);
  return allowed ? <Banking /> : (
    <div className="page">
      <div className="page-head"><div className="grow"><h1>Banking</h1><p>Account balances and transactions from your Barclays accounts.</p></div></div>
      <Card><EmptyState title="Banking is private">Only a workspace owner or admin can see bank accounts and transactions. Ask one of them if you need a number from here.</EmptyState></Card>
    </div>
  );
}

const accountLabel = (a: Pick<BankAccount, "name" | "institution" | "mask" | "account_type">) =>
  `${a.name || [a.institution, a.account_type && sentence(a.account_type)].filter(Boolean).join(" ") || "Account"}${a.mask ? ` ••${a.mask}` : ""}`;

function Banking() {
  const { workspace } = useWorkspace();
  const ws = workspace.id;
  const { filters, set, interval: auto } = useFilters();
  const [interval, setInterval_] = useInterval(auto);

  const summary = useBankSummary(ws, filters);
  const s = summary.data;
  const cur = (filters.currency ?? s?.balances[0]?.currency ?? s?.flow[0]?.currency ?? s?.accounts[0]?.currency ?? "gbp").toLowerCase();
  const f = useMemo(() => ({ ...filters, currency: cur }), [filters, cur]);
  const ready = !!s;
  const series = useBankSeries(ws, f, interval, { currency: cur }, ready);
  const currencies = useMemo(() => {
    const all = new Set<string>([...(s?.balances ?? []).map((b) => b.currency), ...(s?.flow ?? []).map((b) => b.currency), ...(s?.accounts ?? []).map((a) => a.currency)]);
    return [...all].sort().map((currency) => ({ currency, net_revenue_cents: 0 }));
  }, [s]);
  const bal = s?.balances.find((b) => b.currency === cur);
  const flow = s?.flow.find((b) => b.currency === cur);
  const noData = !!s && !s.is_demo && s.accounts.length === 0;
  const points = series.data?.points ?? [];
  const x = axisLabel(interval);
  const m = (v: number | null | undefined) => (v == null ? "—" : money(v, cur));
  const accounts = (s?.accounts ?? []).filter((a) => a.currency === cur);
  const stale = accounts.map((a) => a.balance_at).filter((d): d is string => !!d).sort()[0];

  return (
    <div className="page">
      <div className="page-head">
        <div className="grow"><h1>Banking</h1><p>Account balances and transactions from your Barclays accounts.</p></div>
        <Button size="sm" onClick={() => { void summary.refetch(); void series.refetch(); }} loading={summary.isFetching}>Refresh</Button>
      </div>
      <FilterBar filters={{ ...filters, currency: cur }} set={set} currencies={currencies} showCompare={false} />

      <ProviderBanner provider="barclays" status={s?.status} isDemo={s?.is_demo} hasData={!!s && s.accounts.length > 0} />
      {summary.isError && <Card><ErrorState error={summary.error} onRetry={() => summary.refetch()} /></Card>}

      <KpiEmpty.Provider value={noData}>
      <div className="grid kpis">
        <Kpi accent label="Balance" loading={summary.isLoading} value={s && m(bal?.balance_cents)} foot={bal && `${int(bal.accounts)} account${bal.accounts === 1 ? "" : "s"}${stale ? ` · as of ${timeAgo(stale)}` : ""}`} hint="What the bank says is in the accounts (booked balance), as of the last import" />
        <Kpi label="Available" loading={summary.isLoading} value={s && m(bal?.available_cents)} hint="Balance you can spend, if the bank reports it" />
        <Kpi label="Money in" loading={summary.isLoading} value={s && m(flow?.money_in_cents ?? 0)} foot={flow && `${int(flow.transactions)} transactions`} />
        <Kpi label="Money out" loading={summary.isLoading} value={s && m(flow?.money_out_cents ?? 0)} />
        <Kpi label="Net" loading={summary.isLoading} value={s && <span style={{ whiteSpace: "nowrap" }}>{`${(flow?.net_cents ?? 0) > 0 ? "+" : ""}${m(flow?.net_cents ?? 0)}`}</span>} foot="Money in − money out" />
      </div>
      </KpiEmpty.Provider>

      <Card title="Accounts" sub={`${int(accounts.length)} in ${cur.toUpperCase()}`}>
        {summary.isLoading ? <Skeleton h={90} /> : !accounts.length ? <EmptyState title={noData ? "No accounts yet" : `No ${cur.toUpperCase()} accounts`}>{noData ? "Connect Barclays to see your accounts here." : "Pick another currency above."}</EmptyState> : (
          <div className="acct-grid">
            {accounts.map((a) => (
              <div className="acct" key={a.id}>
                <div className="row wrap"><b className="grow trunc" title={accountLabel(a)}>{accountLabel(a)}</b>{a.account_type && <Badge plain>{sentence(a.account_type)}</Badge>}</div>
                <div className="kpi-value num">{m(a.balance_cents)}</div>
                <div className="faint" style={{ fontSize: 12 }}>
                  {a.available_cents != null && a.available_cents !== a.balance_cents ? `${m(a.available_cents)} available · ` : ""}
                  {a.balance_at ? `balance as of ${dateLong(a.balance_at)}` : "no balance reported"}
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>

      <div className="grid g11">
        <ChartCard ws={ws} id="bank-flow" title="Money in and out" sub={`${INTERVAL_LABEL[interval]}, ${cur.toUpperCase()}`} types={["bar", "area", "line"]} defaults={{ type: "bar" }}
          series={[{ key: "money_in_cents", label: "Money in", color: "#34d399" }, { key: "money_out_cents", label: "Money out", color: "#f472b6" }]}
          extra={<IntervalSeg value={interval} onChange={setInterval_} />}
          status={{ loading: !ready || series.isLoading, error: series.error, onRetry: () => series.refetch(), empty: noData || !points.length, emptyTitle: noData ? "No accounts yet" : "No transactions in this period", emptyText: noData ? "Connect Barclays to see money in and out." : "Try a wider date range." }}>
          {(st) => <SeriesChart ariaLabel="Money in and out" data={points} xKey="period_start" xFmt={x} tipFmt={dateLong} fmt={(v) => money(v, cur, { compact: true })}
            series={[{ key: "money_in_cents", label: "Money in", color: "#34d399" }, { key: "money_out_cents", label: "Money out", color: "#f472b6" }]} settings={st} />}
        </ChartCard>
        <ChartCard ws={ws} id="bank-balance" title="Balance over time" sub={series.data?.balance_estimated ? "Worked back from today's balance and the transactions since" : "Balance at the end of each period"} types={["line", "area", "bar"]} defaults={{ type: "line" }}
          series={[{ key: "balance_cents", label: "Balance" }]}
          status={{ loading: !ready || series.isLoading, error: series.error, onRetry: () => series.refetch(), empty: noData || !points.length, emptyTitle: noData ? "No accounts yet" : "No data in this period" }}>
          {(st) => <SeriesChart ariaLabel="Balance over time" data={points} xKey="period_start" xFmt={x} tipFmt={dateLong} fmt={(v) => money(v, cur, { compact: true })} series={[{ key: "balance_cents", label: "Balance" }]} settings={st} fitY />}
        </ChartCard>
      </div>

      <TransactionsCard ws={ws} f={f} accounts={accounts} ready={ready} noData={noData} />
      <p className="faint" style={{ fontSize: 12 }}>Dates are UTC · BLOOM only reads: it can't move money · banks share booked transactions, so pending ones can be missing.</p>
    </div>
  );
}

function Row({ t }: { t: BankTransaction }) {
  const who = t.counterparty ?? t.description ?? t.reference ?? "—";
  return (
    <tr>
      <td className="muted num">{dateLong(t.booked_at)}</td>
      <td><div className="trunc" style={{ maxWidth: 340 }} title={who}>{who}</div>{t.counterparty && t.description && t.description !== t.counterparty && <div className="faint trunc" style={{ fontSize: 12, maxWidth: 340 }} title={t.description}>{t.description}</div>}</td>
      <td className="muted">{t.account_name ?? "Account"}{t.account_mask ? <span className="faint"> ••{t.account_mask}</span> : null}</td>
      <td className={`r num ${t.amount_cents > 0 ? "pos" : ""}`}>{t.amount_cents > 0 ? "+" : t.amount_cents < 0 ? "−" : ""}{money(Math.abs(t.amount_cents), t.currency)}</td>
    </tr>
  );
}

function TransactionsCard({ ws, f, accounts, ready, noData }: { ws: string; f: ReturnType<typeof useFilters>["filters"]; accounts: BankAccount[]; ready: boolean; noData: boolean }) {
  const [q, setQ] = useState("");
  const [direction, setDirection] = useState("");
  const [picked, setAccount] = useState("");
  // `accounts` are the ones in the chosen currency: an account picked earlier that isn't in this currency no longer applies
  const account = accounts.some((a) => a.id === picked) ? picked : "";
  const dq = useDebounced(q.trim(), 300);
  const query = useBankTransactions(ws, f, { q: dq || undefined, direction: direction || undefined, account: account || undefined }, ready);
  const rows = query.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <Card title="Transactions" sub="Booked transactions in this period, newest first"
      actions={<div className="row wrap">
        <label className="sr-only" htmlFor="b-dir">Direction</label>
        <select id="b-dir" className="select" value={direction} onChange={(e) => setDirection(e.target.value)}>
          <option value="">Money in and out</option><option value="in">Money in</option><option value="out">Money out</option>
        </select>
        {accounts.length > 1 && (
          <>
            <label className="sr-only" htmlFor="b-acct">Account</label>
            <select id="b-acct" className="select" value={account} onChange={(e) => setAccount(e.target.value)} style={{ maxWidth: 200 }}>
              <option value="">All accounts</option>
              {accounts.map((a) => <option key={a.id} value={a.id}>{accountLabel(a)}</option>)}
            </select>
          </>
        )}
        <SearchBox value={q} onChange={setQ} label="Search transactions" placeholder="Search description" />
        <ExportCsv name={csvName("bank-transactions", f.from, f.to)} columns={BANK_COLUMNS} disabled={noData || !ready || !rows.length}
          fetchPage={async (cursor) => { const p = await fetchBankTransactionsPage(ws, f, { q: dq || undefined, direction: direction || undefined, account: account || undefined }, cursor, 100); return { items: p.items, next: p.next_cursor ?? undefined }; }} />
      </div>} flush>
      {noData ? <EmptyState title="No transactions yet">Connect Barclays to see transactions here.</EmptyState>
        : !ready || query.isLoading ? <div style={{ padding: 18 }}><Skeleton h={240} /></div>
        : query.isError ? <ErrorState error={query.error} onRetry={() => query.refetch()} />
        : !rows.length ? <EmptyState title="No matching transactions">Try a wider date range or clear the filters.</EmptyState>
        : (
          <>
            <div className="table-wrap"><table className="t">
              <thead><tr><th>Date</th><th>Description</th><th>Account</th><th className="r">Amount</th></tr></thead>
              <tbody>{rows.map((t) => <Row key={t.id} t={t} />)}</tbody>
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
