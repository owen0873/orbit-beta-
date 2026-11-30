import { useCustomer } from "../../api/hooks";
import { Avatar, Badge, Drawer, ErrorState, Spinner, StatusBadge } from "../../components/ui";
import { dateLong, dateTime, int, money, timeAgo, titleCase } from "../../lib/format";

export function CustomerDrawer({ ws, id, onClose }: { ws: string; id: string | null; onClose: () => void }) {
  const q = useCustomer(ws, id);
  const c = q.data;
  const kv = (k: string, v: React.ReactNode) => <div className="row" style={{ justifyContent: "space-between", padding: "9px 0", borderBottom: "1px solid var(--line)" }}><span className="muted">{k}</span><span className="num" style={{ textAlign: "right" }}>{v}</span></div>;
  return (
    <Drawer open={!!id} onClose={onClose} title={c ? <div className="row"><Avatar name={c.name} seed={c.email ?? c.id} /><div style={{ minWidth: 0 }}><h3 className="trunc">{c.name ?? c.email ?? "Unnamed customer"}</h3><p className="muted trunc">{c.email ?? c.customer_id}</p></div></div> : <h3>Customer</h3>}>
      {q.isLoading ? <Spinner /> : q.isError ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : c && (
        <>
          <div className="row wrap"><StatusBadge status={c.subscription_status} />{c.churned_at && <Badge kind="neg" plain>Churned {dateLong(c.churned_at)}</Badge>}{c.days_since_last_activity != null && <Badge plain>Last seen {c.days_since_last_activity}d ago</Badge>}</div>
          <div>
            {kv("Customer ID", c.customer_id)}
            {kv("Customer since", dateLong(c.acquired_at ?? c.created_at))}
            {kv("First purchase", dateLong(c.first_purchase_at))}
            {kv("Last activity", c.last_activity_at ? `${timeAgo(c.last_activity_at)} · ${dateLong(c.last_activity_at)}` : "—")}
            {kv("Purchases", int(c.purchase_count))}
          </div>

          <section><h4 style={{ marginBottom: 8 }}>Lifetime value</h4>
            {c.stats_by_currency.length === 0 ? <p className="muted">No payments yet.</p> : (
              <div className="stack" style={{ gap: 8 }}>{c.stats_by_currency.map((s) => (
                <div key={s.currency} className="card" style={{ padding: 14 }}>
                  <div className="row"><span className="kpi-value num">{money(s.net_cents, s.currency)}</span><span className="muted">net {s.currency.toUpperCase()}</span></div>
                  <div className="faint" style={{ fontSize: 12.5, marginTop: 4 }}>{money(s.paid_cents, s.currency)} paid · {money(s.refunded_cents, s.currency)} refunded · {int(s.payments)} {s.payments === 1 ? "payment" : "payments"} · avg {money(s.avg_payment_cents, s.currency)}</div>
                </div>))}</div>)}
          </section>

          <section><h4 style={{ marginBottom: 8 }}>Subscriptions</h4>
            {!c.subscriptions.length ? <p className="muted">No subscriptions.</p> : c.subscriptions.map((s) => (
              <div key={s.id} className="card" style={{ padding: 14, marginBottom: 8 }}>
                <div className="row"><b className="grow trunc">{s.plan_name ?? "Subscription"}</b><StatusBadge status={s.status} /></div>
                <div className="muted" style={{ fontSize: 12.5, marginTop: 4 }}>{money(s.unit_amount_cents, s.currency)} / {s.interval_count > 1 ? `${s.interval_count} ` : ""}{s.billing_interval}{s.mrr_cents != null && ` · MRR ${money(s.mrr_cents, s.currency)}`}</div>
                <div className="faint" style={{ fontSize: 12.5 }}>Started {dateLong(s.started_at)}{s.canceled_at ? ` · ended ${dateLong(s.canceled_at)}` : s.cancel_at_period_end ? ` · cancels ${dateLong(s.current_period_end)}` : s.current_period_end ? ` · renews ${dateLong(s.current_period_end)}` : ""}</div>
              </div>))}
          </section>

          <section><h4 style={{ marginBottom: 8 }}>Transactions</h4>
            {!c.recent_transactions.length ? <p className="muted">No transactions.</p> : (
              <div>{c.recent_transactions.map((t) => (
                <div key={t.id} className="row" style={{ padding: "9px 0", borderBottom: "1px solid var(--line)" }}>
                  <div className="grow"><div className="trunc">{t.product_name ?? t.description ?? titleCase(t.type)}</div><div className="faint" style={{ fontSize: 12 }}>{dateTime(t.occurred_at)}</div></div>
                  <StatusBadge status={t.status} /><b className={`num ${t.type === "refund" ? "neg" : ""}`}>{t.type === "refund" ? "−" : ""}{money(Math.abs(t.amount_cents), t.currency)}</b>
                </div>))}
                {c.has_more_transactions && <p className="faint" style={{ marginTop: 8, fontSize: 12.5 }}>Showing the most recent. Older transactions are in the Revenue page.</p>}</div>)}
          </section>

          <section><h4 style={{ marginBottom: 8 }}>Activity</h4>
            {!c.activity.length ? <p className="muted">No activity recorded.</p> : c.activity.map((a) => (
              <div key={a.id} className="row" style={{ padding: "8px 0", borderBottom: "1px solid var(--line)", alignItems: "flex-start" }}>
                <Badge plain>{titleCase(a.type)}</Badge><span className="grow muted">{a.description ?? ""}</span><span className="faint num" style={{ fontSize: 12 }}>{timeAgo(a.occurred_at)}</span>
              </div>))}
          </section>
          {c.is_demo && <p className="faint" style={{ fontSize: 12 }}>Demo customer: invented data.</p>}
        </>
      )}
    </Drawer>
  );
}
