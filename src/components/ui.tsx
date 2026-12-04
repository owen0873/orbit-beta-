import { createContext, useContext, useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import { ApiError } from "../api/client";
import { IconAlert, IconArrowDown, IconArrowUp, IconInbox, IconX } from "./icons";
import { signedPercent } from "../lib/format";

export const cx = (...a: (string | false | null | undefined)[]) => a.filter(Boolean).join(" ");

export function Card({ title, sub, actions, children, flush, className }: { title?: ReactNode; sub?: ReactNode; actions?: ReactNode; children: ReactNode; flush?: boolean; className?: string }) {
  return (
    <section className={cx("card", className)}>
      {(title || actions) && (
        <header className="card-head">
          <div className="grow">{title && <h3>{title}</h3>}{sub && <p className="sub">{sub}</p>}</div>
          {actions}
        </header>
      )}
      <div className={cx("card-body", flush && "flush")}>{children}</div>
    </section>
  );
}

export function Delta({ value, invert, label }: { value: number | null | undefined; invert?: boolean; label?: string }) {
  if (value == null) return <span className="delta flat" title="No baseline in the comparison period">n/a</span>;
  const good = invert ? value < 0 : value > 0;
  const kind = Math.abs(value) < 0.05 ? "flat" : good ? "up" : "down";
  return (
    <span className={cx("delta", kind)} title={label}>
      {value > 0.05 ? <IconArrowUp width={11} height={11} /> : value < -0.05 ? <IconArrowDown width={11} height={11} /> : null}
      {signedPercent(Math.abs(value) < 0.05 ? 0 : value)}
    </span>
  );
}

/**
 * A page that has nothing imported yet wraps its tiles in `<KpiEmpty.Provider value>`: every tile then reads "—" instead of a
 * zero (which would claim "you made £0") or a blank, and drops its comparison, because there is nothing to compare.
 */
export const KpiEmpty = createContext(false);

export function Kpi({ label, value, change, invert, foot, accent, loading, hint }: { label: string; value: ReactNode; change?: number | null; invert?: boolean; foot?: ReactNode; accent?: boolean; loading?: boolean; hint?: string }) {
  const empty = useContext(KpiEmpty) && !loading;
  return (
    <div className={cx("card kpi", accent && "accent")}>
      <div className="kpi-label" title={hint}>{label}</div>
      {loading ? <div className="skel" style={{ height: 30, width: "60%" }} /> : <div className="kpi-value num">{empty ? "—" : value}</div>}
      <div className="kpi-foot">
        {!loading && !empty && change !== undefined && <Delta value={change} invert={invert} />}
        {!loading && !empty && foot}
      </div>
    </div>
  );
}

export const Skeleton = ({ h = 220, className }: { h?: number; className?: string }) => <div className={cx("skel", className)} style={{ height: h, width: "100%" }} role="status" aria-label="Loading" />;
export const Spinner = () => <span className="spinner" role="status" aria-label="Loading" />;

export function EmptyState({ title, children, action, icon }: { title: string; children?: ReactNode; action?: ReactNode; icon?: ReactNode }) {
  return (
    <div className="state">
      <div className="ico">{icon ?? <IconInbox width={19} height={19} />}</div>
      <h4>{title}</h4>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}

export function ErrorState({ error, onRetry, compact }: { error: unknown; onRetry?: () => void; compact?: boolean }) {
  const msg = error instanceof ApiError ? error.message : error instanceof Error ? error.message : "Something went wrong.";
  return (
    <div className="state err" role="alert" style={compact ? { padding: "20px 12px" } : undefined}>
      <div className="ico"><IconAlert width={19} height={19} /></div>
      <h4>Couldn't load this</h4>
      <p>{msg}</p>
      {onRetry && <button className="btn sm" onClick={onRetry}>Try again</button>}
    </div>
  );
}

export function Banner({ kind = "info", children, action }: { kind?: "info" | "demo" | "bad" | "good"; children: ReactNode; action?: ReactNode }) {
  return <div className={cx("banner", kind)} role={kind === "bad" ? "alert" : "status"}><div className="grow">{children}</div>{action}</div>;
}

export function Badge({ kind, children, plain }: { kind?: "pos" | "neg" | "warn" | "accent"; children: ReactNode; plain?: boolean }) {
  return <span className={cx("badge", kind, plain && "plain")}>{children}</span>;
}

export function Segmented<T extends string>({ value, onChange, options, label }: { value: T; onChange: (v: T) => void; options: { id: T; label: string }[]; label?: string }) {
  return (
    <div className="seg" role="group" aria-label={label}>
      {options.map((o) => <button key={o.id} type="button" aria-pressed={o.id === value} onClick={() => onChange(o.id)}>{o.label}</button>)}
    </div>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: (id: string) => ReactNode }) {
  const id = useId();
  return <div className="field"><label htmlFor={id}>{label}</label>{children(id)}{hint && <span className="hint">{hint}</span>}</div>;
}

export function Button({ variant, size, loading, children, ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "danger" | "ghost"; size?: "sm"; loading?: boolean }) {
  return <button {...p} disabled={p.disabled || loading} className={cx("btn", variant, size, p.className)}>{loading && <Spinner />}{children}</button>;
}

/** Click-outside + Escape aware popover used by the chart settings. */
export function Popover({ trigger, children, label }: { trigger: (p: { open: boolean; toggle: () => void }) => ReactNode; children: ReactNode; label: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", down); document.addEventListener("keydown", key);
    return () => { document.removeEventListener("mousedown", down); document.removeEventListener("keydown", key); };
  }, [open]);
  return (
    <div className="pop-wrap" ref={ref}>
      {trigger({ open, toggle: () => setOpen((o) => !o) })}
      {open && <div className="pop" role="dialog" aria-label={label}>{children}</div>}
    </div>
  );
}

export function Drawer({ open, onClose, title, children }: { open: boolean; onClose: () => void; title: ReactNode; children: ReactNode }) {
  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <>
      <div className="scrim" onClick={onClose} />
      <aside className="drawer" role="dialog" aria-modal="true" aria-label="Details">
        <div className="drawer-head"><div className="grow">{title}</div><button className="btn icon ghost" onClick={onClose} aria-label="Close"><IconX /></button></div>
        <div className="drawer-body">{children}</div>
      </aside>
    </>
  );
}

export function Modal({ open, onClose, title, children }: { open: boolean; onClose: () => void; title: string; children: ReactNode }) {
  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [open, onClose]);
  if (!open) return null;
  return (<><div className="scrim" onClick={onClose} /><div className="modal" role="dialog" aria-modal="true" aria-label={title}><h3>{title}</h3>{children}</div></>);
}

const AV = ["#8b7cf6", "#f472b6", "#38bdf8", "#fbbf24", "#34d399", "#fb923c"];
export function Avatar({ name, seed }: { name?: string | null; seed: string }) {
  const label = (name || seed || "?").trim();
  const initials = label.split(/[\s@._-]+/).filter(Boolean).slice(0, 2).map((s) => s[0]!.toUpperCase()).join("") || "?";
  let h = 0; for (const c of seed) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return <span className="avatar" style={{ background: AV[h % AV.length] }} aria-hidden="true">{initials}</span>;
}

export function StatusBadge({ status }: { status: string | null | undefined }) {
  if (!status) return <Badge plain>No subscription</Badge>;
  const kind = status === "active" ? "pos" : status === "trialing" ? "accent" : status === "past_due" || status === "unpaid" || status === "incomplete" ? "warn" : status === "canceled" || status === "failed" ? "neg" : undefined;
  return <Badge kind={kind}>{status.replace(/_/g, " ")}</Badge>;
}
