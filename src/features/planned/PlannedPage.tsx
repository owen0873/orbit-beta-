import { Link } from "react-router-dom";
import { Banner, Card } from "../../components/ui";
import { useWorkspace } from "../../workspace/WorkspaceContext";
import { PLANS, type PlanId } from "./plans";

export function PlannedPage({ plan }: { plan: PlanId }) {
  const { workspace } = useWorkspace();
  const p = PLANS[plan];
  return (
    <div className="page">
      <div className="page-head"><div className="grow"><h1>{p.title}</h1><p>{p.lead}</p></div></div>
      <Banner kind="info"><b>Planned.</b> This page isn't live yet, so there is nothing on it. It is part of what BLOOM is being built to do.</Banner>
      <div className="grid g11">
        <Card title="What you'll see here">
          <ul className="plan-list">{p.points.map((x) => <li key={x}>{x}</li>)}</ul>
        </Card>
        <Card title="What it needs">
          <p className="muted">This page will need {p.needs}, which BLOOM doesn't support yet.</p>
          <p style={{ marginTop: 12 }}><Link to={`/${workspace.id}/integrations`} className="plan-link">See what's connected today</Link></p>
        </Card>
      </div>
    </div>
  );
}
