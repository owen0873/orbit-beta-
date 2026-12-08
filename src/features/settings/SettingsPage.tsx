import { Link } from "react-router-dom";
import type { Role } from "../../api/types";
import { useWorkspace } from "../../workspace/WorkspaceContext";
import { Card } from "../../components/ui";
import { AccountSettings } from "./AccountSettings";
import { TeamSettings } from "./TeamSettings";
import { WorkspaceSettings } from "./WorkspaceSettings";

export function SettingsPage() {
  const { workspace } = useWorkspace();
  return (
    <div className="page">
      <div className="page-head">
        <div className="grow">
          <h1>Settings</h1>
          <p>This workspace, who's in it, and your own account.</p>
        </div>
      </div>
      <WorkspaceSettings />
      <TeamSettings ws={workspace.id} role={workspace.role as Role} demo={!!workspace.is_demo} />
      <AccountSettings />
      <Card title="Your data">
        <div className="stack" style={{ gap: 8 }}>
          <p className="muted">Disconnect a service, and choose whether to delete what it imported, on the <Link className="inline-link" to={`/${workspace.id}/integrations`}>Integrations</Link> page.</p>
          <p className="muted">Tables on the Revenue, Customers, Store and Banking pages can be downloaded as CSV from their cards.</p>
          <p className="muted">How BLOOM handles your data: <a className="inline-link" href="/privacy.html" target="_blank" rel="noopener noreferrer">Privacy Policy</a> and <a className="inline-link" href="/terms.html" target="_blank" rel="noopener noreferrer">Terms of Service</a>. Questions or deletion requests: <a className="inline-link" href="mailto:f03623090@gmail.com">f03623090@gmail.com</a>.</p>
        </div>
      </Card>
    </div>
  );
}
