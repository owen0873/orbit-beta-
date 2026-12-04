import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { invalidateData, useCatalog, useIntegrations } from "../../api/hooks";
import type { ProviderId, ProviderInfo } from "../../api/server";
import type { Integration } from "../../api/types";
import { useWorkspace } from "../../workspace/WorkspaceContext";
import { Badge, Banner, Button, Card, EmptyState, ErrorState, Skeleton } from "../../components/ui";
import type { Logo } from "../../marketing/logos";
import { ConnectModal } from "./ConnectModal";
import { ConnectionCard, RepositoriesCard } from "./ConnectionCard";
import { TILES, labelOf, logoOf, type Tile } from "./providers";
import { problemText } from "./problems";
import { useSync } from "./SyncProvider";

type Flash = { kind: "good" | "bad" | "info"; text: string };

/** One badge for everything connected under a provider. */
function tileBadge(list: Integration[]) {
  const live = list.filter((i) => i.status !== "disconnected");
  if (!live.length) return <Badge plain>Not connected</Badge>;
  if (live.some((i) => i.status === "error")) return <Badge kind="neg">Needs attention</Badge>;
  if (live.some((i) => i.status === "pending")) return <Badge kind="warn">Finishing setup</Badge>;
  if (live.some((i) => i.syncing || i.needs_continue)) return <Badge kind="accent">Importing</Badge>;
  return <Badge kind="pos">{live.length > 1 ? `${live.length} connected` : "Connected"}</Badge>;
}

export function IntegrationsPage() {
  const { workspace } = useWorkspace();
  const ws = workspace.id;
  const qc = useQueryClient();
  const sync = useSync();
  const [sp, setSp] = useSearchParams();
  const catalog = useCatalog();
  const q = useIntegrations(ws);
  const [flash, setFlash] = useState<Flash | null>(null);
  const [connecting, setConnecting] = useState<{ provider: ProviderInfo; reconnect?: Integration } | null>(null);

  const demo = !!workspace.is_demo;
  const canManage = (workspace.role === "owner" || workspace.role === "admin") && !demo;
  const server = catalog.data?.server;
  const providers = useMemo(() => new Map((catalog.data?.providers ?? []).map((p) => [p.id, p])), [catalog.data]);
  const live = useMemo(() => (q.data ?? []).filter((i) => i.status !== "disconnected"), [q.data]);
  const hasGithub = live.some((i) => i.provider === "github" && i.status === "connected");

  // Back from a provider's sign-in page: say what happened, then clean the address so a refresh doesn't repeat it.
  useEffect(() => {
    const connected = sp.get("connected");
    const failed = sp.get("error");
    if (!connected && !failed) return;
    if (connected) {
      setFlash({ kind: "good", text: `${labelOf(connected)} connected. BLOOM is importing your data now; this page updates as it arrives.` });
      void invalidateData(qc);
      sync.kick();
    } else {
      setFlash({ kind: "bad", text: problemText(failed, labelOf(sp.get("provider"))) });
    }
    const next = new URLSearchParams(sp);
    for (const k of ["connected", "error", "provider"]) next.delete(k);
    setSp(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sp]);

  // A link like /integrations?connect=github (from a data page that has nothing to show yet) opens that provider's dialog.
  useEffect(() => {
    const want = sp.get("connect");
    if (!want) return;
    if (catalog.isLoading) return; // wait for what the server offers
    const provider = providers.get(want as ProviderId);
    if (provider && canManage) setConnecting({ provider });
    else if (provider && !canManage) setFlash({ kind: "info", text: demo ? "Demo workspaces can't connect real accounts." : "Only a workspace owner or admin can connect accounts." });
    const next = new URLSearchParams(sp);
    next.delete("connect");
    setSp(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sp, catalog.isLoading, providers, canManage]);

  const why = demo ? "Demo workspaces can't connect real accounts." : !canManage ? "Only a workspace owner or admin can connect accounts." : !server ? "Checking what this server can connect…" : undefined;

  return (
    <div className="page">
      <div className="page-head">
        <div className="grow">
          <h1>Integrations</h1>
          <p>Connect the tools BLOOM reads data from. Every connection is read-only, and credentials are kept encrypted on the server: they never reach your browser.</p>
        </div>
      </div>

      {flash && <Banner kind={flash.kind} action={<Button size="sm" variant="ghost" onClick={() => setFlash(null)}>Dismiss</Button>}>{flash.text}</Banner>}
      {demo && <Banner kind="demo">This is a <b>demo workspace</b>. Real integrations can't be connected here; create a new workspace for your business.</Banner>}
      {!demo && !canManage && <Banner kind="info">Only a workspace owner or admin can connect or disconnect accounts. You can still see what's connected.</Banner>}
      {catalog.isError && !demo && <Banner kind="demo"><b>Connecting is unavailable right now.</b> {(catalog.error as Error).message}</Banner>}
      {server && !server.ready && !demo && (
        <Banner kind="demo"><b>This BLOOM server isn't fully set up yet.</b> Missing: {(server.missing ?? []).join(", ")}. The steps are in docs/INTEGRATIONS.md.</Banner>
      )}

      <svg width="0" height="0" aria-hidden="true" focusable="false" style={{ position: "absolute" }}>
        <defs>
          <linearGradient id="int-glass" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#ffffff" stopOpacity=".95" />
            <stop offset=".5" stopColor="#d9d2ff" stopOpacity=".55" />
            <stop offset="1" stopColor="#ffffff" stopOpacity=".25" />
          </linearGradient>
        </defs>
      </svg>

      {q.isLoading ? <Skeleton h={220} /> : q.isError ? <Card><ErrorState error={q.error} onRetry={() => q.refetch()} /></Card> : (
        <>
          <div className="int-grid">
            {TILES.map((t) => {
              const list = t.id ? (q.data ?? []).filter((i) => i.provider === t.id) : [];
              const info = t.id ? providers.get(t.id) : undefined;
              const some = list.some((i) => i.status !== "disconnected");
              return (
                <ProviderTile key={t.name} tile={t} logo={logoOf(t.name)}
                  status={t.id ? tileBadge(list) : <Badge plain>Planned</Badge>}
                  action={t.id && (
                    <Button size="sm" variant={some ? undefined : "primary"} disabled={!canManage || !info} title={why}
                      aria-label={some ? `Add another ${t.name} account` : `Connect ${t.name}`}
                      onClick={() => info && setConnecting({ provider: info })}>
                      {some ? "Add another" : "Connect"}
                    </Button>
                  )} />
              );
            })}
          </div>

          {live.length === 0 ? (
            <Card><EmptyState title="Nothing connected yet">Pick a tool above. BLOOM starts importing as soon as it's connected, and the pages fill in as the data arrives.</EmptyState></Card>
          ) : (
            <div className="stack conn-list">
              {live.map((i) => (
                <ConnectionCard key={i.id} ws={ws} i={i} canManage={canManage}
                  onReconnect={(x) => { const p = providers.get(x.provider as ProviderId); if (p) setConnecting({ provider: p, reconnect: x }); }}
                  onFlash={(kind, text) => setFlash({ kind, text })} />
              ))}
            </div>
          )}

          {hasGithub && <RepositoriesCard ws={ws} canManage={canManage} />}
        </>
      )}

      {connecting && server && (
        <ConnectModal ws={ws} provider={connecting.provider} reconnect={connecting.reconnect}
          serverReady={server.ready} serverMissing={server.missing ?? []}
          onClose={() => setConnecting(null)}
          onConnected={(p) => {
            setConnecting(null);
            setFlash({ kind: "good", text: `${p.label} connected. BLOOM is importing your data now; this page updates as it arrives.` });
          }} />
      )}
    </div>
  );
}

function ProviderTile({ tile, logo, status, action }: { tile: Tile; logo?: Logo; status: React.ReactNode; action?: React.ReactNode }) {
  const [, , w, h] = (logo?.vb ?? "0 0 0 0").split(" ").map(Number);
  return (
    <article className="int-tile" style={{ ["--tint" as string]: logo?.tint }}>
      <div className="int-logo">
        {logo && <svg viewBox={logo.vb} aria-hidden="true" focusable="false" style={{ width: w * logo.k, height: h * logo.k }}><path d={logo.path} fill="url(#int-glass)" stroke="rgba(255,255,255,.5)" strokeWidth=".25" /></svg>}
      </div>
      <h3>{tile.name}</h3>
      <p className="muted">{tile.blurb}</p>
      <div className="int-foot">{status}{action}</div>
    </article>
  );
}
