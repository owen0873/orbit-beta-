import { createContext, useContext, useEffect, useState } from "react";
import { Navigate, Outlet, useLocation, useParams } from "react-router-dom";
import { useCreateDemoWorkspace, useCreateWorkspace, useWorkspaces } from "../api/hooks";
import type { Workspace } from "../api/types";
import { Button, EmptyState, ErrorState, Field, Spinner } from "../components/ui";

const LAST = "bloom:last-workspace";
export const lastWorkspace = (): string | null => { try { return localStorage.getItem(LAST); } catch { return null; } };
const remember = (id: string) => { try { localStorage.setItem(LAST, id); } catch { /* ignore */ } };

interface Ctx { workspace: Workspace; workspaces: Workspace[] }
const WsCtx = createContext<Ctx | null>(null);
export function useWorkspace() {
  const v = useContext(WsCtx);
  if (!v) throw new Error("useWorkspace outside a workspace route");
  return v;
}

/** One click: a separate, read-only workspace with clearly labelled sample data so every chart has something to show. */
export function DemoWorkspaceButton({ onCreated, label = "Explore with sample data" }: { onCreated?: (w: Workspace) => void; label?: string }) {
  const demo = useCreateDemoWorkspace();
  return (
    <div className="stack" style={{ gap: 6 }}>
      <Button loading={demo.isPending} onClick={() => demo.mutate(undefined, { onSuccess: (w) => onCreated?.(w) })}>{label}</Button>
      {demo.isError && <p className="neg" role="alert">{(demo.error as Error).message}</p>}
      <p className="faint" style={{ fontSize: 12.5 }}>Creates a separate demo workspace. Every number in it is invented and labelled as such.</p>
    </div>
  );
}

function FullPage({ children }: { children: React.ReactNode }) { return <div className="login"><div className="card login-card">{children}</div></div>; }

export function CreateWorkspaceForm({ onCreated, autoFocus }: { onCreated?: (w: Workspace) => void; autoFocus?: boolean }) {
  const create = useCreateWorkspace();
  const [name, setName] = useState("");
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); if (name.trim()) create.mutate(name.trim(), { onSuccess: (w) => onCreated?.(w) }); }}>
      <Field label="Workspace name" hint="One workspace per business. Its data is isolated from every other workspace.">
        {(id) => <input id={id} className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} placeholder="Acme Inc." autoFocus={autoFocus} />}
      </Field>
      {create.isError && <p className="neg" role="alert">{(create.error as Error).message}</p>}
      <Button variant="primary" type="submit" loading={create.isPending} disabled={!name.trim()}>Create workspace</Button>
    </form>
  );
}

/** `/` and the Stripe return URL (`/integrations?stripe=…`) carry no workspace id: pick one and keep the query string. */
export function WorkspaceRedirect({ suffix = "overview" }: { suffix?: string }) {
  const { data, isLoading, isError, error, refetch } = useWorkspaces();
  const { search } = useLocation();
  if (isLoading) return <FullPage><div className="row"><Spinner /> Loading your workspaces…</div></FullPage>;
  if (isError) return <FullPage><ErrorState error={error} onRetry={() => refetch()} /></FullPage>;
  if (!data?.length) {
    return (
      <FullPage>
        <h2>Welcome to BLOOM</h2>
        <p className="muted">Create your first workspace to get started.</p>
        <CreateWorkspaceForm autoFocus onCreated={(w) => { remember(w.id); }} />
        <hr style={{ border: 0, borderTop: "1px solid var(--line, #2a2e3a)", margin: "18px 0" }} />
        <DemoWorkspaceButton onCreated={(w) => { remember(w.id); }} />
      </FullPage>
    );
  }
  const last = lastWorkspace();
  const target = data.find((w) => w.id === last) ?? data[0];
  return <Navigate to={`/${target.id}/${suffix}${search}`} replace />;
}

export function WorkspaceGate() {
  const { workspaceId } = useParams();
  const { data, isLoading, isError, error, refetch } = useWorkspaces();
  useEffect(() => { if (workspaceId) remember(workspaceId); }, [workspaceId]);
  if (isLoading) return <FullPage><div className="row"><Spinner /> Loading workspace…</div></FullPage>;
  if (isError) return <FullPage><ErrorState error={error} onRetry={() => refetch()} /></FullPage>;
  const ws = data?.find((w) => w.id === workspaceId);
  if (!ws) {
    return data?.length
      ? <FullPage><EmptyState title="Workspace not found" action={<a className="btn" href={`/${data[0].id}/overview`}>Go to {data[0].name}</a>}>It doesn't exist or you aren't a member.</EmptyState></FullPage>
      : <Navigate to="/" replace />;
  }
  return <WsCtx.Provider value={{ workspace: ws, workspaces: data! }}><Outlet /></WsCtx.Provider>;
}
