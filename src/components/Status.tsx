import { Link } from "react-router-dom";
import type { DataStatus } from "../api/schema-aliases";
import { timeAgo } from "../lib/format";
import { Banner } from "./ui";
import { useWorkspace } from "../workspace/WorkspaceContext";

/** Tells the truth about where the numbers come from: demo data, not connected, or live with a sync time. */
export function DataBanner({ isDemo, status }: { isDemo?: boolean; status?: DataStatus }) {
  const { workspace } = useWorkspace();
  if (isDemo) return <Banner kind="demo"><b>Demo data.</b> Every figure here is invented for development and is not from a connected account.</Banner>;
  if (status && !status.stripe_connected) {
    return (
      <Banner kind="info" action={<Link className="btn sm primary" to={`/${workspace.id}/integrations`}>Connect Stripe</Link>}>
        <b>Stripe isn't connected.</b> Nothing is shown because there's no real data yet. ORBIT never fills the gap with made-up numbers.
      </Banner>
    );
  }
  if (status && status.stripe_connected && !status.has_transactions) {
    return <Banner kind="info"><b>Stripe is connected</b>, but no payments have been synced yet. The first sync can take a few minutes; check Integrations for progress.</Banner>;
  }
  if (status?.last_synced_at) return <p className="faint" style={{ fontSize: 12.5 }}>Live from Stripe · last synced {timeAgo(status.last_synced_at)}</p>;
  return null;
}
