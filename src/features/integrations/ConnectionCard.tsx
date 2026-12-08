import { useState } from "react";
import { Link } from "react-router-dom";
import { useDisconnect, useRepositories, useSetTracking, useSyncNow, useSyncRuns } from "../../api/hooks";
import type { Integration } from "../../api/types";
import type { ProviderId, SyncResult } from "../../api/server";
import { Badge, Banner, Button, Card, EmptyState, ErrorState, Modal, Skeleton } from "../../components/ui";
import { dateLong, dateTime, int, timeAgo, titleCase } from "../../lib/format";
import { labelOf, logoOf, WHERE } from "./providers";
import { purgeDate } from "./problems";
import { useSync } from "./SyncProvider";

export function ConnectionBadge({ i }: { i?: Pick<Integration, "status" | "syncing" | "needs_continue"> }) {
  if (!i) return <Badge plain>Not connected</Badge>;
  if (i.status === "connected" && (i.syncing || i.needs_continue)) return <Badge kind="accent">Importing</Badge>;
  const m: Record<string, ["pos" | "warn" | "neg" | undefined, string]> = { connected: ["pos", "Connected"], pending: ["warn", "Finishing setup"], error: ["neg", "Needs attention"], disconnected: [undefined, "Disconnected"] };
  const [kind, label] = m[i.status] ?? [undefined, i.status];
  return <Badge kind={kind}>{label}</Badge>;
}

const STEPS: Record<string, string> = {
  customers: "customers", subscriptions: "subscriptions", charges: "payments", refunds: "refunds", products: "products", orders: "orders", repositories: "repositories",
};

/** How long to wait, in plain words. */
export function waitText(seconds?: number): string {
  const s = Math.max(1, Math.round(seconds ?? 60));
  if (s < 90) return `${s} seconds`;
  if (s < 5400) return `${Math.round(s / 60)} minutes`;
  return `${Math.round(s / 3600)} hours`;
}

export function syncMessage(r: SyncResult, label: string): { kind: "good" | "bad" | "info"; text: string } {
  if (r.needs_reconnect || r.skipped === "needs_reconnect") return { kind: "bad", text: `${label} needs to be connected again.` };
  if (r.skipped === "fresh") return { kind: "info", text: `Already up to date. You can sync again in ${waitText(r.retry_in)}.` };
  if (r.skipped === "rate_limited") return { kind: "info", text: `${label} asked BLOOM to slow down. It carries on in ${waitText(r.retry_in)}.` };
  if (r.skipped === "already_running") return { kind: "info", text: "A sync is already running." };
  if (r.ok === false) return { kind: "bad", text: r.error ?? "The sync didn't finish. Try again in a moment." };
  if (r.ran && r.done === false) return { kind: "info", text: "Imported a batch. The rest is on its way." };
  return { kind: "good", text: "Synced." };
}

export function ConnectionCard({ ws, i, canManage, onReconnect, onFlash }: {
  ws: string; i: Integration; canManage: boolean; onReconnect: (i: Integration) => void; onFlash: (kind: "good" | "bad" | "info", text: string) => void;
}) {
  const label = labelOf(i.provider);
  const logo = logoOf(label);
  const sync = useSyncNow(ws);
  const disconnect = useDisconnect(ws);
  const driver = useSync();
  const [confirm, setConfirm] = useState(false);
  const [deleteData, setDeleteData] = useState(false);
  const [history, setHistory] = useState(false);
  const [message, setMessage] = useState<{ kind: "good" | "bad" | "info"; text: string } | null>(null);

  const importing = i.status === "connected" && (i.syncing || i.needs_continue);
  const days = i.expires_at ? Math.ceil((Date.parse(i.expires_at) - Date.now()) / 86400000) : null;
  const expiring = i.status === "connected" && days !== null && days <= 14;
  const purge = purgeDate(i);
  const limitedOrders = i.provider === "shopify" && i.status === "connected" && i.settings?.full_history === false;
  const where = WHERE[i.provider as ProviderId] ?? [];
  const progress = i.progress ?? null;
  const pct = progress?.total ? Math.min(100, Math.round(((progress.done ?? 0) / progress.total) * 100)) : null;

  function syncNow() {
    setMessage(null);
    sync.mutate(i.id, {
      onSuccess: (r) => { setMessage(syncMessage(r, label)); if (r.ran && r.done === false) driver.kick(); },
      onError: (e) => setMessage({ kind: "bad", text: (e as Error).message }),
    });
  }

  return (
    <Card>
      <div className="row wrap conn-head">
        <span className="conn-logo" aria-hidden="true">
          {logo ? <svg viewBox={logo.vb} focusable="false"><path d={logo.path} fill="currentColor" /></svg> : label[0]}
        </span>
        <div className="grow">
          <div className="row wrap"><h3>{label}</h3><ConnectionBadge i={i} /></div>
          <div className="faint conn-sub">
            {i.display_name && <span>{i.display_name}</span>}
            <span>{i.last_synced_at ? `last synced ${timeAgo(i.last_synced_at)}` : i.status === "connected" ? "not synced yet" : "never synced"}</span>
            <span>connected {dateLong(i.created_at)}</span>
          </div>
        </div>
        {canManage && (
          <div className="row wrap">
            {i.status === "connected" && <Button size="sm" onClick={syncNow} loading={sync.isPending || i.syncing} disabled={importing && !i.syncing && driver.running}>Sync now</Button>}
            {(i.status === "error" || expiring) && <Button size="sm" variant="primary" onClick={() => onReconnect(i)}>Reconnect</Button>}
            <Button size="sm" variant="danger" onClick={() => setConfirm(true)}>Disconnect</Button>
          </div>
        )}
      </div>

      {importing && (
        <div className="conn-progress" role="status">
          <div className="row"><span className="spinner" /><span className="muted">Importing{progress?.step ? ` ${STEPS[progress.step] ?? progress.step}` : ""}… this carries on by itself.{pct !== null && progress ? ` ${int(progress.done ?? 0)} of ${int(progress.total ?? 0)}.` : ""}</span></div>
          {pct !== null && <div className="bar-track" aria-hidden="true"><div className="bar-fill" style={{ width: `${pct}%`, background: "var(--accent)" }} /></div>}
        </div>
      )}
      {i.status === "error" && <Banner kind="bad"><b>Needs attention.</b> {i.last_error ?? "BLOOM can't reach this account any more."}</Banner>}
      {purge && <Banner kind="demo">Google requires YouTube data to be removed once access has been withdrawn for a while. <b>Reconnect by {dateLong(purge.toISOString())}</b> to keep what BLOOM imported. After that it is deleted, and connecting again imports it afresh.</Banner>}
      {expiring && <Banner kind="demo"><b>{label}'s permission {days! <= 0 ? "has ended" : `ends ${days === 1 ? "tomorrow" : `in ${days} days`}`}</b> ({dateLong(i.expires_at)}). Reconnect to keep the data coming.</Banner>}
      {i.status === "connected" && i.last_error && !expiring && <p className="faint conn-note">Last problem: {i.last_error}</p>}
      {limitedOrders && <p className="faint conn-note">Shopify shares only the last 60 days of orders with this connection, so older orders aren't in BLOOM. Importing them needs Shopify's read_all_orders approval (see docs/INTEGRATIONS.md).</p>}
      {message && <Banner kind={message.kind} action={<Button size="sm" variant="ghost" onClick={() => setMessage(null)}>Dismiss</Button>}>{message.text}</Banner>}

      {where.length > 0 && i.status !== "error" && (
        <p className="faint conn-where">Shows up in {where.map((w, n) => <span key={w.to}>{n > 0 && (n === where.length - 1 ? " and " : ", ")}<Link className="plan-link" to={`/${ws}/${w.to}`}>{w.label}</Link></span>)}.</p>
      )}

      <details className="conn-history" onToggle={(e) => setHistory((e.currentTarget as HTMLDetailsElement).open)}>
        <summary>Sync history</summary>
        {history && <History ws={ws} id={i.id} />}
      </details>

      <Modal open={confirm} onClose={() => setConfirm(false)} title={`Disconnect ${label}?`}>
        <p className="muted">BLOOM forgets the access it was given and stops syncing. Your {label} account isn't affected.</p>
        <label className="check"><input type="checkbox" checked={deleteData} onChange={(e) => setDeleteData(e.target.checked)} />Also delete the {label} data BLOOM imported</label>
        {disconnect.isError && <p className="neg" role="alert">{(disconnect.error as Error).message}</p>}
        <div className="row">
          <Button onClick={() => setConfirm(false)}>Cancel</Button>
          <Button className="right" variant="danger" loading={disconnect.isPending}
            onClick={() => disconnect.mutate({ id: i.id, deleteData }, {
              onSuccess: (r) => {
                setConfirm(false);
                onFlash(r.viaServer ? "good" : "info", r.viaServer ? `${label} disconnected.` : `${label} disconnected in BLOOM. BLOOM's server couldn't be reached, so also remove BLOOM in ${label}'s own settings.`);
              },
            })}>Disconnect</Button>
        </div>
      </Modal>
    </Card>
  );
}

function History({ ws, id }: { ws: string; id: string }) {
  const runs = useSyncRuns(ws, id);
  if (runs.isLoading) return <Skeleton h={60} />;
  if (runs.isError) return <ErrorState error={runs.error} onRetry={() => runs.refetch()} compact />;
  if (!runs.data?.length) return <EmptyState title="No syncs yet">The first sync starts as soon as the account is connected.</EmptyState>;
  return (
    <div className="table-wrap"><table className="t">
      <thead><tr><th>Started</th><th>Type</th><th>Status</th><th>Result</th></tr></thead>
      <tbody>{runs.data.slice(0, 8).map((r) => (
        <tr key={r.id}><td className="muted num">{dateTime(r.started_at)}</td><td>{titleCase(r.kind)}</td>
          <td><Badge kind={r.status === "succeeded" ? "pos" : r.status === "failed" ? "neg" : "warn"}>{r.status}</Badge></td>
          <td className="muted trunc" style={{ maxWidth: 360 }}>{r.error ?? (Object.entries(r.stats ?? {}).map(([k, v]) => `${titleCase(k)}: ${v}`).join(" · ") || "—")}</td></tr>))}</tbody>
    </table></div>
  );
}

/** Which GitHub repositories BLOOM counts. A repository that is switched off is left out of every number and chart. */
export function RepositoriesCard({ ws, canManage }: { ws: string; canManage: boolean }) {
  const repos = useRepositories(ws);
  const track = useSetTracking(ws);
  const items = repos.data?.items ?? [];
  return (
    <Card title="GitHub repositories" sub="Switch a repository off and BLOOM leaves it out of every number and chart.">
      {repos.isLoading ? <Skeleton h={80} /> : repos.isError ? <ErrorState error={repos.error} onRetry={() => repos.refetch()} compact /> : !items.length ? (
        <EmptyState title="No repositories yet">They appear after the first import finishes.</EmptyState>
      ) : (
        <ul className="repo-list">
          {items.map((r) => (
            <li key={r.id} className={r.tracking_enabled ? undefined : "off"}>
              <label className="check">
                <input type="checkbox" checked={r.tracking_enabled} disabled={!canManage || track.isPending} aria-label={`Track ${r.full_name}`} onChange={(e) => track.mutate({ id: r.id, enabled: e.target.checked })} />
                <span className="grow">
                  <b>{r.html_url ? <a className="plan-link" href={r.html_url} target="_blank" rel="noopener noreferrer">{r.full_name}</a> : r.full_name}</b>
                  {r.is_private && <Badge plain>Private</Badge>}{r.is_archived && <Badge plain>Archived</Badge>}
                </span>
              </label>
              <span className="faint num repo-stats">{int(r.deployments_30d)} deploys · {int(r.failed_builds_30d)} failed builds · {int(r.commits_30d)} commits (30 days)</span>
            </li>
          ))}
        </ul>
      )}
      {track.isError && <p className="neg" role="alert" style={{ marginTop: 10 }}>{(track.error as Error).message}</p>}
    </Card>
  );
}
