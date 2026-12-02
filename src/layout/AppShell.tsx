import { useState } from "react";
import { NavLink, Outlet, useNavigate } from "react-router-dom";
import { useAuth } from "../auth/AuthProvider";
import { useWorkspace, CreateWorkspaceForm, DemoWorkspaceButton } from "../workspace/WorkspaceContext";
import { Badge, Button, Modal } from "../components/ui";
import { IconLogout, IconMenu, IconPlug, IconPlus, IconRevenue, IconRocket, IconUsers } from "../components/icons";
import { BrandMark } from "../components/BrandMark";

export function AppShell() {
  const { workspace, workspaces } = useWorkspace();
  const { email, signOut } = useAuth();
  const nav = useNavigate();
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const base = `/${workspace.id}`;
  const close = () => setOpen(false);

  return (
    <div className={`app${open ? " nav-open" : ""}`}>
      {open && <div className="scrim" style={{ zIndex: 39 }} onClick={close} />}
      <aside className="sidebar" aria-label="Main navigation">
        <div className="brand"><BrandMark />BLOOM</div>
        <nav className="nav" onClick={close}>
          <div className="nav-label">Intelligence</div>
          <NavLink to={`${base}/revenue`}><IconRevenue />Revenue</NavLink>
          <NavLink to={`${base}/customers`}><IconUsers />Customers</NavLink>
          <button className="nav-item" disabled aria-disabled="true" title="Needs the GitHub integration (backend stage 5)" style={{ opacity: 0.55, cursor: "not-allowed" }}><IconRocket />Deployments<span className="soon">Soon</span></button>
          <div className="nav-label">Workspace</div>
          <NavLink to={`${base}/integrations`}><IconPlug />Integrations</NavLink>
        </nav>
        <div className="sidebar-foot">
          <div className="muted trunc" style={{ padding: "6px 12px", fontSize: 12.5 }} title={email ?? ""}>{email ?? "Signed in"}</div>
          <button className="nav-item btn ghost" style={{ width: "100%", justifyContent: "flex-start" }} onClick={() => void signOut()}><IconLogout />Sign out</button>
        </div>
      </aside>
      <div className="main">
        <header className="topbar">
          <button className="btn icon ghost menu-btn" aria-label="Open menu" onClick={() => setOpen(true)}><IconMenu /></button>
          <label className="sr-only" htmlFor="ws-switch">Workspace</label>
          <select id="ws-switch" className="select" value={workspace.id} onChange={(e) => nav(`/${e.target.value}/revenue`)} style={{ maxWidth: 240 }}>
            {workspaces.map((w) => <option key={w.id} value={w.id}>{w.name}{w.is_demo ? " (demo)" : ""}</option>)}
          </select>
          <Button size="sm" variant="ghost" onClick={() => setCreating(true)}><IconPlus />New workspace</Button>
          {workspace.is_demo && <Badge kind="warn" plain>Demo data</Badge>}
        </header>
        <Outlet />
      </div>
      <Modal open={creating} onClose={() => setCreating(false)} title="New workspace">
        <CreateWorkspaceForm autoFocus onCreated={(w) => { setCreating(false); nav(`/${w.id}/revenue`); }} />
        <hr style={{ border: 0, borderTop: "1px solid var(--line, #2a2e3a)", margin: "18px 0" }} />
        <DemoWorkspaceButton onCreated={(w) => { setCreating(false); nav(`/${w.id}/revenue`); }} />
      </Modal>
    </div>
  );
}
