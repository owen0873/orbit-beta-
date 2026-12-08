import { useEffect, useMemo, useState } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../auth/AuthProvider";
import { useWorkspace, CreateWorkspaceForm, DemoWorkspaceButton } from "../workspace/WorkspaceContext";
import { Badge, Button, Modal } from "../components/ui";
import { IconChevron, IconHome, IconLogout, IconMenu, IconPlus, IconSliders } from "../components/icons";
import { BrandMark } from "../components/BrandMark";
import { SyncProvider } from "../features/integrations/SyncProvider";
import { navFor, sectionForPath } from "./nav";

const CLOSED_KEY = "bloom.nav.closed";
/** Sections the person has collapsed. Remembered in this browser only; if storage is blocked the sidebar just starts fully open. */
function readClosed(): Set<string> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(CLOSED_KEY) ?? "[]");
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  } catch { return new Set(); }
}
function saveClosed(s: Set<string>) {
  try { localStorage.setItem(CLOSED_KEY, JSON.stringify([...s])); } catch { /* storage unavailable */ }
}

export function AppShell() {
  const { workspace, workspaces } = useWorkspace();
  const { email, signOut } = useAuth();
  const nav = useNavigate();
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [closed, setClosed] = useState(readClosed);
  const { pathname } = useLocation();
  const base = `/${workspace.id}`;
  const close = () => setOpen(false);
  const active = sectionForPath(pathname, base);
  const sections = useMemo(() => navFor(workspace.role), [workspace.role]);

  // Going to a page opens its part of the sidebar, so you can always see where you are.
  useEffect(() => {
    if (!active) return;
    setClosed((c) => {
      if (!c.has(active)) return c;
      const n = new Set(c); n.delete(active); saveClosed(n); return n;
    });
  }, [active]);
  const toggle = (id: string) => setClosed((c) => {
    const n = new Set(c);
    if (n.has(id)) n.delete(id); else n.add(id);
    saveClosed(n);
    return n;
  });

  return (
    <SyncProvider ws={workspace.id} demo={!!workspace.is_demo}>
    <div className={`app${open ? " nav-open" : ""}`}>
      {open && <div className="scrim" style={{ zIndex: 39 }} onClick={close} />}
      <aside className="sidebar" aria-label="Main navigation">
        <div className="brand"><BrandMark />BLOOM</div>
        <nav className="nav" aria-label="Sections" onClick={(e) => { if ((e.target as HTMLElement).closest("a")) close(); }}>
          <NavLink to={`${base}/overview`} className="nav-top"><IconHome /><span>Overview</span></NavLink>
          {sections.map((sec) => {
            const isOpen = !closed.has(sec.id);
            const allSoon = sec.items.every((i) => i.soon); // a part that is entirely planned says so once, on its heading
            return (
              <div className="nav-sec" key={sec.id}>
                <button type="button" className="nav-head" aria-expanded={isOpen} aria-controls={`nav-${sec.id}`} onClick={() => toggle(sec.id)}>
                  <sec.icon /><span>{sec.label}</span>{allSoon && <span className="soon">Soon</span>}<IconChevron className="chev" />
                </button>
                {isOpen && (
                  <div className="nav-sub" id={`nav-${sec.id}`}>
                    {sec.items.map((it) => (
                      <NavLink key={it.to} to={`${base}/${it.to}`} end={it.end}>{it.label}{it.soon && !allSoon && <span className="soon">Soon</span>}</NavLink>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </nav>
        <div className="sidebar-foot">
          <NavLink to={`${base}/settings`} className="nav-link" onClick={close}><IconSliders />Settings</NavLink>
          <div className="muted trunc" style={{ padding: "6px 12px", fontSize: 12.5 }} title={email ?? ""}>{email ?? "Signed in"}</div>
          <button className="nav-item btn ghost" style={{ width: "100%", justifyContent: "flex-start" }} onClick={() => void signOut()}><IconLogout />Sign out</button>
          <div className="legal"><a href="/privacy.html" target="_blank" rel="noopener noreferrer">Privacy</a><a href="/terms.html" target="_blank" rel="noopener noreferrer">Terms</a></div>
        </div>
      </aside>
      <div className="main">
        <header className="topbar">
          <button className="btn icon ghost menu-btn" aria-label="Open menu" onClick={() => setOpen(true)}><IconMenu /></button>
          <label className="sr-only" htmlFor="ws-switch">Workspace</label>
          <select id="ws-switch" className="select" value={workspace.id} onChange={(e) => nav(`/${e.target.value}/overview`)} style={{ maxWidth: 240 }}>
            {workspaces.map((w) => <option key={w.id} value={w.id}>{w.name}{w.is_demo ? " (demo)" : ""}</option>)}
          </select>
          <Button size="sm" variant="ghost" onClick={() => setCreating(true)}><IconPlus />New workspace</Button>
          {workspace.is_demo && <Badge kind="warn" plain>Demo data</Badge>}
        </header>
        <Outlet />
      </div>
      <Modal open={creating} onClose={() => setCreating(false)} title="New workspace">
        <CreateWorkspaceForm autoFocus onCreated={(w) => { setCreating(false); nav(`/${w.id}/overview`); }} />
        <hr style={{ border: 0, borderTop: "1px solid var(--line, #2a2e3a)", margin: "18px 0" }} />
        <DemoWorkspaceButton onCreated={(w) => { setCreating(false); nav(`/${w.id}/overview`); }} />
      </Modal>
    </div>
    </SyncProvider>
  );
}
