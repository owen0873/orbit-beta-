import { ApiError } from "../../api/client";
import { errorMissing, errorReason } from "../../api/server";

/**
 * Why a connection didn't happen, in words a person can act on. The server sends back a short reason code when someone
 * returns from a provider's sign-in page (`?error=denied&provider=github`); a direct connection comes with its own message.
 */
const PROBLEMS: Record<string, (provider: string) => string> = {
  bad_key: (p) => `${p} didn't accept that. Check it and try again.`,
  key_too_powerful: () => "That key can change things in your account. Create a restricted key with read-only access instead.",
  missing_permission: (p) => `${p} didn't give BLOOM every permission it needs. Connect again and keep every box ticked.`,
  provider_unreachable: (p) => `Couldn't reach ${p}. Try again in a minute.`,
  bad_shop: () => "That isn't a Shopify store address. It looks like your-store.myshopify.com.",
  bad_method: () => "That way of connecting isn't available.",
  invalid_state: () => "That sign-in link expired or didn't match, so nothing was connected. Please start again.",
  denied: (p) => `${p} wasn't approved, so nothing was connected.`,
  expired_code: (p) => `${p}'s approval expired. Please start again.`,
  installation_not_found: () => "GitHub didn't list that installation for your account. Please start again.",
  not_owner: () => "Only the owner of a GitHub account, or an admin of an organization, can connect it to BLOOM.",
  no_refresh_token: () => "Google didn't let BLOOM stay connected. Remove BLOOM at myaccount.google.com/permissions, then connect again.",
  no_channel: () => "That Google account doesn't have a YouTube channel. Choose the account (or brand account) that owns your channel.",
  no_accounts: () => "Barclays didn't share any accounts. Connect again and choose the accounts to share.",
  bank_unavailable: () => "Barclays isn't available for that kind of account through BLOOM's open-banking provider.",
  account_in_use: (p) => `That ${p} account is already connected to another BLOOM workspace. Disconnect it there first.`,
  demo_workspace: () => "Demo workspaces can't connect real accounts. Create a new workspace for your business.",
  forbidden: () => "Only a workspace owner or admin can connect accounts.",
  server_not_configured: (p) => `${p} isn't set up on this BLOOM server yet. See docs/INTEGRATIONS.md.`,
  provider_error: (p) => `${p} reported a problem. Please try again.`,
  failed: () => "Something went wrong. Please try again.",
};

export const problemText = (reason: string | null | undefined, provider: string): string => (reason && PROBLEMS[reason]?.(provider)) || PROBLEMS.failed(provider);

/** What to tell someone whose attempt to connect was refused. The server's own message is already written for people; a server that isn't set up says what is missing. */
export function connectErrorText(e: unknown, provider: string): string {
  if (!(e instanceof ApiError)) return "Something went wrong. Please try again.";
  const missing = errorMissing(e);
  if (missing.length) return `${provider} isn't set up on this BLOOM server yet. Missing: ${missing.join(", ")}. See docs/INTEGRATIONS.md.`;
  if (e.status >= 500 && !errorReason(e) && !e.message) return "Something went wrong. Please try again.";
  return e.message || problemText(errorReason(e), provider);
}

/**
 * Google asks that YouTube data is deleted within 30 days of access being withdrawn. BLOOM's daily job deletes what a YouTube
 * connection imported once it has been failing this many days (a margin inside those 30). Reconnecting before then keeps it all.
 */
export const YOUTUBE_PURGE_DAYS = 25;
/** When that deletion will happen for a failing YouTube connection, or null when it doesn't apply. */
export function purgeDate(i: { provider: string; status: string; error_since?: string | null }): Date | null {
  if (i.provider !== "youtube" || i.status !== "error" || !i.error_since) return null;
  const since = new Date(i.error_since).getTime();
  return Number.isNaN(since) ? null : new Date(since + YOUTUBE_PURGE_DAYS * 86_400_000);
}
