import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { useConnectStripe, useDisconnect, useIntegrations, useSyncIntegration, useSyncRuns } from "../../api/hooks";
import type { Integration } from "../../api/types";
import { useWorkspace } from "../../workspace/WorkspaceContext";
import { Badge, Banner, Button, Card, EmptyState, ErrorState, Modal, Skeleton } from "../../components/ui";
import { dateTime, timeAgo } from "../../lib/format";

const REASONS: Record<string, string> = {
  access_denied: "You cancelled the connection on Stripe.",
  invalid_state: "The connection link expired. Please try again.",
  account_in_use: "That Stripe account is already connected to another workspace.",
};

function statusBadge(i?: Integration) {
  if (!i) return <Badge plain>Not connected</Badge>;
  const m: Record<string, ["pos" | "warn" | "neg" | undefined, string]> = { connected: ["pos", "Connected"], pending: ["warn", "Finishing setup"], error: ["neg", "Needs attention"], disconnected: [undefined, "Disconnected"] };
  const [kind, label] = m[i.status] ?? [undefined, i.status];
  return <Badge kind={kind}>{label}</Badge>;
}

export function IntegrationsPage() {
  const { workspace } = useWorkspace();
  const ws = workspace.id;
  const qc = useQueryClient();
  const [sp, setSp] = useSearchParams();
  const [flash, setFlash] = useState<{ kind: "good" | "bad"; text: string } | null>(null);
  const q = useIntegrations(ws);
  const stripe = q.data?.find((i) => i.provider === "stripe");
  const canManage = workspace.role === "owner" || workspace.role === "admin";

  // Handle the redirect back from Stripe, then clean the URL so a refresh doesn't replay the message.
  useEffect(() => {
    const r = sp.get("stripe");
    if (!r) return;
    if (r === "connected") { setFlash({ kind: "good", text: "Stripe connected. Your first sync is running; data will appear as it arrives." }); qc.invalidateQueries(); }
    else setFlash({ kind: "bad", text: REASONS[sp.get("reason") ?? ""] ?? "Stripe couldn't be connected. Please try again." });
    const next = new URLSearchParams(sp); next.delete("stripe"); next.delete("reason");
    setSp(next, { replace: true });
  }, [sp, setSp, qc]);

  return (
    <div className="page">
      <div className="page-head"><div className="grow"><h1>Integrations</h1><p>Connect the tools ORBIT reads data from. Credentials are stored encrypted on the server and never reach your browser.</p></div></div>
      {flash && <Banner kind={flash.kind} action={<Button size="sm" variant="ghost" onClick={() => setFlash(null)}>Dismiss</Button>}>{flash.text}</Banner>}
      {workspace.is_demo && <Banner kind="demo">This is a <b>demo workspace</b>. Real integrations can't be connected here; create a new workspace for your business.</Banner>}
      {q.isLoading ? <Skeleton h={180} /> : q.isError ? <Card><ErrorState error={q.error} onRetry={() => q.refetch()} /></Card> : (
        <div className="stack">
          <StripeCard ws={ws} integration={stripe} canManage={canManage} demo={workspace.is_demo} />
          <div className="grid g11">
            <ComingSoon name="GitHub" desc="Deployment Intelligence: deployments, build duration, failures and repository activity from GitHub Actions." note="Backend stage 5" />
            <ComingSoon name="CRM (HubSpot, Salesforce…)" desc="Sync contacts and deals into the Customers view. The customer model is provider-agnostic, so this plugs in without changes." note="Planned" />
          </div>
        </div>
      )}
    </div>
  );
}

function ComingSoon({ name, desc, note }: { name: string; desc: string; note: string }) {
  return (
    <Card><div className="row" style={{ marginBottom: 6 }}><h3 className="grow">{name}</h3><Badge plain>{note}</Badge></div><p className="muted">{desc}</p><div style={{ marginTop: 14 }}><Button size="sm" disabled>Not available yet</Button></div></Card>
  );
}

function StripeCard({ ws, integration, canManage, demo }: { ws: string; integration?: Integration; canManage: boolean; demo: boolean }) {
  const connect = useConnectStripe(ws);
  const sync = useSyncIntegration(ws);
  const disconnect = useDisconnect(ws);
  const runs = useSyncRuns(ws, integration?.id);
  const [confirm, setConfirm] = useState(false);
  const [deleteData, setDeleteData] = useState(false);
  const active = integration && integration.status !== "disconnected";
  const running = runs.data?.some((r) => r.status === "running") || sync.isPending;

  function start() {
    connect.mutate(undefined, { onSuccess: ({ url }) => { window.location.assign(url); } });
  }
  return (
    <Card>
      <div className="row wrap" style={{ alignItems: "flex-start" }}>
        <div className="avatar" style={{ background: "linear-gradient(135deg,#635bff,#8b7cf6)", width: 40, height: 40, borderRadius: 11, color: "#fff", fontSize: 18 }}>S</div>
        <div className="grow">
          <div className="row"><h3>Stripe</h3>{statusBadge(active ? integration : undefined)}</div>
          <p className="muted">Payments, subscriptions, refunds and customers. Read-only access; ORBIT can't move money.</p>
          {active && (
            <div className="faint" style={{ fontSize: 12.5, marginTop: 6 }}>
              {integration.display_name ?? integration.external_account_id}{integration.external_account_id && integration.display_name ? ` · ${integration.external_account_id}` : ""} · last synced {timeAgo(integration.last_synced_at)}
            </div>
          )}
        </div>
        <div className="row">
          {active ? (
            <>
              <Button size="sm" onClick={() => sync.mutate(integration.id)} loading={running} disabled={integration.status !== "connected"}>Sync now</Button>
              <Button size="sm" variant="danger" disabled={!canManage} onClick={() => setConfirm(true)}>Disconnect</Button>
            </>
          ) : (
            <Button variant="primary" onClick={start} loading={connect.isPending} disabled={!canManage || demo} title={!canManage ? "Only owners and admins can connect integrations" : undefined}>Connect Stripe</Button>
          )}
        </div>
      </div>
      {connect.isError && <p className="neg" role="alert" style={{ marginTop: 10 }}>{(connect.error as Error).message}</p>}
      {sync.isError && <p className="neg" role="alert" style={{ marginTop: 10 }}>{(sync.error as Error).message}</p>}
      {!canManage && !active && <p className="faint" style={{ marginTop: 10 }}>Ask a workspace owner or admin to connect Stripe.</p>}
      {integration?.last_error && integration.status !== "disconnected" && <Banner kind="bad"><b>Last error:</b> {integration.last_error}</Banner>}

      {active && (
        <div style={{ marginTop: 18 }}>
          <h4 style={{ marginBottom: 8, fontSize: 13 }} className="muted">Sync history</h4>
          {runs.isLoading ? <Skeleton h={60} /> : !runs.data?.length ? <EmptyState title="No syncs yet">The first sync starts automatically after connecting.</EmptyState> : (
            <div className="table-wrap"><table className="t">
              <thead><tr><th>Started</th><th>Type</th><th>Status</th><th>Result</th></tr></thead>
              <tbody>{runs.data.slice(0, 6).map((r) => (
                <tr key={r.id}><td className="muted num">{dateTime(r.started_at)}</td><td>{r.kind}</td>
                  <td><Badge kind={r.status === "succeeded" ? "pos" : r.status === "failed" ? "neg" : "warn"}>{r.status}</Badge></td>
                  <td className="muted trunc" style={{ maxWidth: 360 }}>{r.error ?? Object.entries(r.stats ?? {}).map(([k, v]) => `${k.replace(/_/g, " ")}: ${v}`).join(" · ") ?? "—"}</td></tr>))}</tbody>
            </table></div>
          )}
        </div>
      )}

      <Modal open={confirm} onClose={() => setConfirm(false)} title="Disconnect Stripe?">
        <p className="muted">ORBIT will stop receiving payment events. Your Stripe account isn't affected.</p>
        <label className="check"><input type="checkbox" checked={deleteData} onChange={(e) => setDeleteData(e.target.checked)} />Also delete the synced Stripe data from ORBIT</label>
        {disconnect.isError && <p className="neg" role="alert">{(disconnect.error as Error).message}</p>}
        <div className="row"><Button onClick={() => setConfirm(false)}>Cancel</Button>
          <Button className="right" variant="danger" loading={disconnect.isPending} onClick={() => integration && disconnect.mutate({ id: integration.id, deleteData }, { onSuccess: () => setConfirm(false) })}>Disconnect</Button></div>
      </Modal>
    </Card>
  );
}
