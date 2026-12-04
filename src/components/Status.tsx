import { Link } from "react-router-dom";
import type { DataStatus } from "../api/types";
import type { ProviderStatus } from "../api/types";
import type { ProviderId } from "../api/server";
import { labelOf } from "../features/integrations/providers";
import { dateLong, timeAgo, titleCase } from "../lib/format";
import { Banner } from "./ui";
import { useWorkspace } from "../workspace/WorkspaceContext";

const canConnect = (role: string | null | undefined) => role === "owner" || role === "admin";

/** Tells the truth about where the revenue and customer numbers come from: demo data, not connected, or live with a sync time. */
export function DataBanner({ isDemo, status }: { isDemo?: boolean; status?: DataStatus }) {
  const { workspace } = useWorkspace();
  if (isDemo) return <Banner kind="demo"><b>Demo data.</b> Every figure here is invented for development and is not from a connected account.</Banner>;
  if (!status) return null;
  // older servers only know about Stripe
  const connected = status.revenue_connected ?? status.stripe_connected;
  const sources = status.sources ?? (status.stripe_connected ? ["stripe"] : []);
  const names = sources.map((s) => labelOf(s)).join(" and ");
  if (!connected) {
    return (
      <Banner kind="info" action={<Link className="btn sm" to={`/${workspace.id}/integrations`}>Integrations</Link>}>
        <b>No real data yet.</b> This workspace has no connected account, so nothing is shown. BLOOM never fills the gap with made-up numbers. Connect Stripe or Shopify, or switch to a demo workspace (top left) to see the charts working.
      </Banner>
    );
  }
  if (!status.has_transactions) {
    return <Banner kind="info"><b>{names || "Your account"} {sources.length > 1 ? "are" : "is"} connected</b>, but no payments have been imported yet. The first import can take a few minutes; check Integrations for progress.</Banner>;
  }
  if (status.last_synced_at) return <p className="faint" style={{ fontSize: 12.5 }}>Live from {names || "your accounts"} · last synced {timeAgo(status.last_synced_at)}</p>;
  return null;
}

const WHAT: Record<ProviderId, string> = {
  stripe: "payments, subscriptions and refunds",
  shopify: "orders, customers, products and sales",
  github: "deployments, commits, build failures and development activity",
  youtube: "channel revenue, subscribers and growth",
  barclays: "account balances and transactions",
};

/**
 * The honest line at the top of a page that shows one connected account's data: demo, not connected, lost access, still
 * importing, connected with nothing yet, or live with a sync time. Never leaves a page looking empty without saying why.
 */
export function ProviderBanner({ provider, status, isDemo, hasData, canManage }: {
  provider: ProviderId;
  status?: ProviderStatus;
  isDemo?: boolean;
  /** whether anything has been imported for this account yet */
  hasData?: boolean;
  /** whether the person may connect accounts (owners and admins); defaults to the current workspace role */
  canManage?: boolean;
}) {
  const { workspace } = useWorkspace();
  const label = labelOf(provider);
  const may = canManage ?? canConnect(workspace.role);
  const go = `/${workspace.id}/integrations`;

  if (isDemo) return <Banner kind="demo"><b>Demo data.</b> Every figure here is invented for development and is not from a connected account.</Banner>;
  if (!status) return null;

  if (status.error && !status.connected) {
    return (
      <Banner kind="bad" action={may ? <Link className="btn sm" to={`${go}?connect=${provider}`}>Reconnect</Link> : undefined}>
        <b>BLOOM lost access to {label}.</b> {status.last_error ?? "Connect it again to keep the data coming."} {hasData ? "What's shown is from the last successful import." : ""}
      </Banner>
    );
  }
  if (!status.connected) {
    return (
      <Banner kind="info" action={may ? <Link className="btn sm primary" to={`${go}?connect=${provider}`}>Connect {label}</Link> : <Link className="btn sm" to={go}>Integrations</Link>}>
        <b>{label} isn't connected.</b> Connect it and BLOOM shows {WHAT[provider]} here. Until then there is nothing on this page, and BLOOM never fills the gap with made-up numbers.
        {!may && " Ask a workspace owner or admin to connect it."}
      </Banner>
    );
  }
  const soon = status.expires_at ? Math.ceil((Date.parse(status.expires_at) - Date.now()) / 86400000) : null;
  return (
    <>
      {status.error && <Banner kind="bad" action={may ? <Link className="btn sm" to={go}>Integrations</Link> : undefined}><b>One {label} account needs attention.</b> {status.last_error ?? "Open Integrations to fix it."}</Banner>}
      {soon !== null && soon <= 14 && <Banner kind="demo" action={may ? <Link className="btn sm" to={go}>Reconnect</Link> : undefined}><b>{label}'s permission {soon <= 0 ? "has ended" : `ends in ${soon} day${soon === 1 ? "" : "s"}`}</b> ({dateLong(status.expires_at)}). Reconnect to keep the data coming.</Banner>}
      {status.needs_continue ? (
        <Banner kind="info"><b>Still importing your {label} history.</b> Numbers fill in as it goes, so they can be incomplete for a little while.</Banner>
      ) : !hasData ? (
        <Banner kind="info"><b>{label} is connected</b>, but nothing has been imported yet. The first import can take a few minutes; check <Link className="plan-link" to={go}>Integrations</Link> for progress.</Banner>
      ) : status.last_synced_at ? (
        <p className="faint" style={{ fontSize: 12.5 }}>Live from {label} · last synced {timeAgo(status.last_synced_at)}</p>
      ) : null}
    </>
  );
}

/** "Successful" → "Successful", "in_progress" → "In progress" */
export const sentence = (s: string) => { const t = titleCase(s).toLowerCase(); return t[0].toUpperCase() + t.slice(1); };
