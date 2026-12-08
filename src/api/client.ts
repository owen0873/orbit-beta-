/**
 * Reading data: the browser talks straight to Supabase. Every request the app makes (`get("/workspaces/…/revenue/summary", {…})`)
 * is translated here into one call to a Postgres function (`api_revenue_summary`, see migrations/). Those functions run as the
 * signed-in user, check workspace membership, and are protected by row-level security. Nothing secret is ever in the browser.
 * Connecting accounts, syncing and disconnecting go to the BLOOM server instead (see server.ts), which holds the credentials.
 */
import { supabase } from "../auth/supabase";

export class ApiError extends Error {
  constructor(public status: number, message: string, public detail?: unknown) {
    super(message);
    this.name = "ApiError";
  }
  get isAuth() { return this.status === 401; }
  get isNotFound() { return this.status === 404; }
}

let onUnauthorized: () => void = () => {};
export function configureApi(opts: { onUnauthorized?: () => void }) {
  if (opts.onUnauthorized) onUnauthorized = opts.onUnauthorized;
}
/** The sign-in is no longer valid (used by server.ts too). */
export function handleUnauthorized() { onUnauthorized(); }

export type Query = Record<string, string | number | boolean | null | undefined>;
export type Args = Record<string, unknown>;
export interface Call { fn: string; args: Args }

// ── path → database function ─────────────────────────────────────────────────────────────────────────────
const UUID = "([0-9a-fA-F-]{36})";
const re = (s: string) => new RegExp(`^/workspaces/${UUID}${s}$`);
const clean = <T,>(v: T | null | undefined | ""): T | null => (v === undefined || v === null || v === "" ? null : v);
const num = (v: unknown) => (v === undefined || v === null || v === "" ? null : Number(v));

const range = (ws: string, q: Query) => ({ p_ws: ws, p_from: clean(q.from), p_to: clean(q.to) });
const filters = (q: Query) => ({ p_currency: clean(q.currency), p_source: clean(q.source), p_product: clean(q.product) });

export function route(method: string, path: string, q: Query = {}, body?: unknown): Call {
  const b = (body ?? {}) as Record<string, unknown>;
  let m: RegExpMatchArray | null;
  if (path === "/workspaces") {
    if (method === "GET") return { fn: "api_list_workspaces", args: {} };
    if (method === "POST") return { fn: "api_create_workspace", args: { p_name: b.name } };
  }
  if (path === "/workspaces/demo" && method === "POST") return { fn: "api_create_demo_workspace", args: {} };
  if (method === "DELETE" && (m = path.match(re("")))) return { fn: "api_delete_demo_workspace", args: { p_ws: m[1] } };

  // team, invitations and the account (migration 0007)
  if (path === "/invites/preview" && method === "POST") return { fn: "api_invite_preview", args: { p_token: b.token } };
  if (path === "/invites/accept" && method === "POST") return { fn: "api_accept_invite", args: { p_token: b.token } };
  if (path === "/account/delete" && method === "POST") return { fn: "api_delete_account", args: { p_confirm_email: b.email } };
  if (method === "GET" && (m = path.match(re("/members")))) return { fn: "api_list_members", args: { p_ws: m[1] } };
  if (method === "GET" && (m = path.match(re("/invites")))) return { fn: "api_list_invites", args: { p_ws: m[1] } };
  if (method === "POST" && (m = path.match(re("/invites")))) return { fn: "api_create_invite", args: { p_ws: m[1], p_email: b.email, p_role: b.role } };
  if (method === "DELETE" && (m = path.match(re(`/invites/${UUID}`)))) return { fn: "api_revoke_invite", args: { p_ws: m[1], p_id: m[2] } };
  if (method === "POST" && (m = path.match(re(`/members/${UUID}/role`)))) return { fn: "api_set_member_role", args: { p_ws: m[1], p_user: m[2], p_role: b.role } };
  if (method === "DELETE" && (m = path.match(re(`/members/${UUID}`)))) return { fn: "api_remove_member", args: { p_ws: m[1], p_user: m[2] } };
  if (method === "POST" && (m = path.match(re("/leave")))) return { fn: "api_leave_workspace", args: { p_ws: m[1] } };
  if (method === "POST" && (m = path.match(re("/transfer")))) return { fn: "api_transfer_ownership", args: { p_ws: m[1], p_user: b.user_id } };
  if (method === "POST" && (m = path.match(re("/rename")))) return { fn: "api_rename_workspace", args: { p_ws: m[1], p_name: b.name } };
  if (method === "POST" && (m = path.match(re("/delete")))) return { fn: "api_delete_workspace", args: { p_ws: m[1] } };

  if (method === "GET") {
    if ((m = path.match(re("/integrations")))) return { fn: "api_integrations", args: { p_ws: m[1] } };
    if ((m = path.match(re(`/integrations/${UUID}/sync-runs`)))) return { fn: "api_sync_runs", args: { p_ws: m[1], p_integration: m[2] } };
    if ((m = path.match(re("/store/summary")))) return { fn: "api_store_summary", args: { ...range(m[1], q), p_compare: clean(q.compare) ?? "previous_period", p_currency: clean(q.currency) } };
    if ((m = path.match(re("/store/timeseries")))) return { fn: "api_store_timeseries", args: { ...range(m[1], q), p_interval: clean(q.interval), p_currency: clean(q.currency) } };
    if ((m = path.match(re("/store/products")))) {
      return { fn: "api_store_products", args: { ...range(m[1], q), p_currency: clean(q.currency), p_q: clean(q.q), p_sort: clean(q.sort) ?? "revenue", p_limit: num(q.limit) ?? 25, p_offset: num(q.offset) ?? 0 } };
    }
    if ((m = path.match(re("/store/orders")))) {
      return { fn: "api_store_orders", args: { ...range(m[1], q), p_q: clean(q.q), p_status: clean(q.status), p_currency: clean(q.currency), p_limit: num(q.limit) ?? 25, p_cursor: clean(q.cursor) } };
    }
    if ((m = path.match(re("/channel/summary")))) return { fn: "api_channel_summary", args: { ...range(m[1], q), p_compare: clean(q.compare) ?? "previous_period", p_channel: clean(q.channel) } };
    if ((m = path.match(re("/channel/timeseries")))) return { fn: "api_channel_timeseries", args: { ...range(m[1], q), p_interval: clean(q.interval), p_channel: clean(q.channel) } };
    if ((m = path.match(re("/bank/summary")))) return { fn: "api_bank_summary", args: range(m[1], q) };
    if ((m = path.match(re("/bank/timeseries")))) return { fn: "api_bank_timeseries", args: { ...range(m[1], q), p_interval: clean(q.interval), p_currency: clean(q.currency), p_account: clean(q.account) } };
    if ((m = path.match(re("/bank/transactions")))) {
      return { fn: "api_bank_transactions", args: { p_ws: m[1], p_account: clean(q.account), p_from: clean(q.from), p_to: clean(q.to), p_direction: clean(q.direction), p_q: clean(q.q), p_currency: clean(q.currency), p_limit: num(q.limit) ?? 25, p_cursor: clean(q.cursor) } };
    }
    if ((m = path.match(re("/dev/summary")))) return { fn: "api_dev_summary", args: { ...range(m[1], q), p_compare: clean(q.compare) ?? "previous_period", p_repo: clean(q.repo) } };
    if ((m = path.match(re("/dev/timeseries")))) return { fn: "api_dev_timeseries", args: { ...range(m[1], q), p_interval: clean(q.interval), p_repo: clean(q.repo) } };
    if ((m = path.match(re("/dev/deployments")))) {
      return { fn: "api_deployments", args: { ...range(m[1], q), p_kind: clean(q.kind), p_status: clean(q.status), p_repo: clean(q.repo), p_q: clean(q.q), p_limit: num(q.limit) ?? 25, p_cursor: clean(q.cursor) } };
    }
    if ((m = path.match(re("/dev/activity")))) {
      return { fn: "api_dev_activity", args: { ...range(m[1], q), p_type: clean(q.type), p_repo: clean(q.repo), p_q: clean(q.q), p_limit: num(q.limit) ?? 25, p_cursor: clean(q.cursor) } };
    }
    if ((m = path.match(re("/dev/repositories")))) return { fn: "api_repositories", args: { p_ws: m[1] } };
    if ((m = path.match(re("/revenue/status")))) return { fn: "api_revenue_status", args: { p_ws: m[1], p_currency: clean(q.currency) } };
    if ((m = path.match(re("/revenue/summary")))) return { fn: "api_revenue_summary", args: { ...range(m[1], q), p_compare: clean(q.compare) ?? "previous_period", ...filters(q) } };
    if ((m = path.match(re("/revenue/timeseries")))) return { fn: "api_revenue_timeseries", args: { ...range(m[1], q), p_interval: clean(q.interval), ...filters(q) } };
    if ((m = path.match(re("/revenue/breakdown")))) return { fn: "api_revenue_breakdown", args: { ...range(m[1], q), p_by: clean(q.by) ?? "product", p_limit: num(q.limit) ?? 10, ...filters(q) } };
    if ((m = path.match(re("/revenue/mrr-history")))) return { fn: "api_mrr_history", args: { p_ws: m[1], p_months: num(q.months) ?? 12, p_currency: clean(q.currency) } };
    if ((m = path.match(re("/revenue/forecast")))) return { fn: "api_revenue_forecast", args: { p_ws: m[1], p_months: num(q.months) ?? 3, p_currency: clean(q.currency) } };
    if ((m = path.match(re("/revenue/transactions")))) {
      return { fn: "api_transactions", args: { ...range(m[1], q), p_type: clean(q.type), p_status: clean(q.status), ...filters(q),
        p_customer_id: clean(q.customer_id), p_q: clean(q.q), p_limit: num(q.limit) ?? 50, p_cursor: clean(q.cursor) } };
    }
    if ((m = path.match(re(`/revenue/transactions/${UUID}`)))) return { fn: "api_transaction", args: { p_ws: m[1], p_id: m[2] } };
    if ((m = path.match(re("/expenses")))) return { fn: "api_expenses", args: { ...range(m[1], q), p_category: clean(q.category), p_limit: num(q.limit) ?? 100 } };
    if ((m = path.match(re("/customers/summary")))) return { fn: "api_customer_summary", args: { ...range(m[1], q), p_compare: clean(q.compare) ?? "previous_period", p_currency: clean(q.currency) } };
    if ((m = path.match(re("/customers/growth")))) return { fn: "api_customer_growth", args: { ...range(m[1], q), p_interval: clean(q.interval) } };
    if ((m = path.match(re("/customers/new-vs-returning")))) return { fn: "api_new_vs_returning", args: { ...range(m[1], q), p_interval: clean(q.interval) } };
    if ((m = path.match(re("/customers/retention")))) return { fn: "api_retention", args: { p_ws: m[1], p_months: num(q.months) ?? 12 } };
    if ((m = path.match(re("/customers/segments")))) return { fn: "api_segments", args: { p_ws: m[1], p_by: clean(q.by) ?? "status", p_currency: clean(q.currency) } };
    if ((m = path.match(re(`/customers/${UUID}`)))) return { fn: "api_customer", args: { p_ws: m[1], p_id: m[2] } };
    if ((m = path.match(re("/customers")))) {
      return { fn: "api_customers", args: { p_ws: m[1], p_q: clean(q.q), p_status: clean(q.status), p_min_spend: num(q.min_spend), p_max_spend: num(q.max_spend),
        p_inactive_days: num(q.inactive_days), p_has_purchases: q.has_purchases === undefined ? null : q.has_purchases, p_sort: clean(q.sort) ?? "created",
        p_order: clean(q.order) ?? "desc", p_currency: clean(q.currency), p_limit: num(q.limit) ?? 50, p_offset: num(q.offset) ?? 0 } };
    }
  }
  if (method === "POST") {
    if ((m = path.match(re("/expenses")))) {
      return { fn: "api_add_expense", args: { p_ws: m[1], p_category: b.category, p_amount_cents: b.amount_cents, p_currency: b.currency, p_incurred_on: b.incurred_on, p_note: clean(b.note as string) } };
    }
    if ((m = path.match(re(`/dev/repositories/${UUID}/tracking`)))) return { fn: "api_set_repository_tracking", args: { p_ws: m[1], p_repo: m[2], p_enabled: b.enabled !== false } };
  }
  if (method === "DELETE") {
    if ((m = path.match(re(`/expenses/${UUID}`)))) return { fn: "api_delete_expense", args: { p_ws: m[1], p_id: m[2] } };
    if ((m = path.match(re(`/integrations/${UUID}`)))) return { fn: "api_disconnect_integration", args: { p_ws: m[1], p_id: m[2], p_delete_data: q.delete_data === true || q.delete_data === "true" } };
  }
  throw new ApiError(404, `Unknown request: ${method} ${path}`);
}

/** Which script adds a function, so "run the migration" can say which one. */
export function migrationFor(message: string): string {
  const fn = /public\.(\w+)/.exec(message)?.[1] ?? "";
  if (/^api_(list_members|list_invites|create_invite|revoke_invite|invite_preview|accept_invite|set_member_role|remove_member|leave_workspace|transfer_ownership|rename_workspace|delete_workspace|delete_account)$/.test(fn)) return "migrations/0007_team_and_account.sql";
  if (/^api_(store|channel|bank|dev|repositor|deployments|set_repository)/.test(fn)) return "migrations/0006_integrations.sql";
  return "the newest script in migrations/ (0005 to 0007)";
}

// ── database errors → friendly ApiError ──────────────────────────────────────────────────────────────────
const STATUS: Record<string, number> = { OR401: 401, OR403: 403, OR404: 404, OR409: 409, OR422: 422, PGRST301: 401, "42501": 403 };
export function toApiError(e: { message?: string; code?: string; details?: string | null }): ApiError {
  const code = e.code ?? "";
  const msg = e.message ?? "";
  if (STATUS[code]) {
    const status = STATUS[code];
    return new ApiError(status, status === 401 ? "Your session has expired. Please sign in again." : msg, e);
  }
  if (code === "PGRST202" || /could not find the function/i.test(msg)) {
    return new ApiError(500, `The database is missing a BLOOM function. Run ${migrationFor(msg)} in the Supabase SQL Editor, then refresh.`, e);
  }
  if (code === "42P01" || /relation .* does not exist/i.test(msg)) {
    return new ApiError(500, "The database tables are missing. Run the four migrations (0001-0004) and then 0005 in the Supabase SQL Editor.", e);
  }
  if (code === "57014") return new ApiError(504, "That took too long. Try a shorter date range.", e);
  if (!code && /fetch|network|load failed/i.test(msg)) return new ApiError(0, "Can't reach Supabase. Check your connection and try again.", e);
  return new ApiError(500, msg || "The database returned an error. Try again shortly.", e);
}

/** Replaceable for tests. */
export type Rpc = (fn: string, args: Args, signal?: AbortSignal) => Promise<unknown>;
const supabaseRpc: Rpc = async (fn, args, signal) => {
  if (!supabase) throw new ApiError(0, "Sign-in isn't configured. Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY.");
  let q = supabase.rpc(fn, args);
  if (signal) q = q.abortSignal(signal);
  const { data, error } = await q;
  if (error) {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    throw toApiError(error);
  }
  return data;
};
let rpcImpl: Rpc = supabaseRpc;
export function setRpc(fn: Rpc | null) { rpcImpl = fn ?? supabaseRpc; }

export async function api<T>(method: string, path: string, opts: { query?: Query; body?: unknown; signal?: AbortSignal } = {}): Promise<T> {
  const { fn, args } = route(method, path, opts.query, opts.body);
  try {
    return (await rpcImpl(fn, args, opts.signal)) as T;
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) onUnauthorized();
    throw e;
  }
}

export const get = <T>(path: string, query?: Query, signal?: AbortSignal) => api<T>("GET", path, { query, signal });
export const post = <T>(path: string, body?: unknown, query?: Query) => api<T>("POST", path, { body: body ?? {}, query });
export const del = <T = void>(path: string, query?: Query) => api<T>("DELETE", path, { query });
