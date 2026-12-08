import type { components } from "./schema";

type S = components["schemas"];
export type Workspace = S["WorkspaceOut"];
export type SyncRun = S["SyncRunOut"];
/** What every revenue and customer page learns about where its numbers come from (the server adds `revenue_connected` and `sources` to the generated shape). */
export type DataStatus = S["DataStatus"] & { revenue_connected?: boolean; sources?: string[] };
export type RevenueSummary = Omit<S["SummaryOut"], "data_status"> & { data_status: DataStatus };
export type RevenueStatus = S["StatusOut"];
export type Timeseries = S["TimeseriesOut"];
export type SeriesPoint = S["SeriesPoint"];
export type Breakdown = S["BreakdownOut"];
export type Mrr = S["MrrOut"];
export type MrrHistory = S["MrrHistoryOut"];
export type Forecast = S["ForecastOut"];
export type Transaction = S["TransactionOut"];
export type TransactionDetail = S["TransactionDetailOut"];
export type TransactionPage = S["TransactionPage"];
export type Expense = S["ExpenseOut"];
export type ExpenseCreate = S["ExpenseCreate"];
export type CustomerSummary = Omit<S["CustomerSummaryOut"], "data_status"> & { data_status: DataStatus };
export type CustomerGrowth = S["GrowthOut"];
export type NewVsReturning = S["NewReturningOut"];
export type Retention = S["RetentionOut"];
export type Segments = S["SegmentsOut"];
export type CustomerPage = S["CustomerPage"];
export type CustomerRow = S["CustomerRow"];
export type CustomerProfile = S["CustomerProfileOut"];

// ── integrations ─────────────────────────────────────────────
export type ConnectionStatus = "connected" | "error" | "pending" | "disconnected";
export interface IntegrationRun { status: string; kind: string; started_at: string; finished_at: string | null; stats: Record<string, unknown> | null; error: string | null }
export interface Integration {
  id: string;
  provider: string;
  status: ConnectionStatus;
  method: string | null;
  display_name: string | null;
  external_account_id: string | null;
  last_synced_at: string | null;
  last_error: string | null;
  /** when the permission the provider gave Bloom ends (Barclays, a Shopify refresh token), if it does */
  expires_at: string | null;
  created_at: string;
  settings: Record<string, unknown>;
  /** a big first import that is still going, done in steps */
  needs_continue: boolean;
  progress: { step?: string; done?: number; total?: number; [k: string]: unknown } | null;
  syncing: boolean;
  last_run: IntegrationRun | null;
  /** when it started failing (only while status is "error") */
  error_since?: string | null;
}
/** Where one provider stands for a workspace (every data page carries this, so it can say so honestly). */
export interface ProviderStatus { connected: boolean; error: boolean; last_synced_at: string | null; last_error: string | null; needs_continue: boolean; expires_at: string | null }

// ── store (Shopify) ──────────────────────────────────────────
export interface DateRange { start: string; end: string }
export interface Comparison { kind: string; start: string; end: string }
export interface StoreTotals {
  orders: number; units: number; gross_sales: number; refunds: number; net_sales: number; taxes: number; shipping: number; discounts: number;
  refunded_orders: number; cancelled_orders: number; avg_order_value: number | null; customers: number; new_customers: number; returning_customers: number;
}
export interface StoreSummary {
  currency: string; available_currencies: string[]; range: DateRange; comparison: Comparison | null;
  current: StoreTotals; previous: StoreTotals | null; change: Record<string, number | null> | null;
  catalog: { products: number; active: number; out_of_stock: number } | null;
  has_orders: boolean; status: ProviderStatus; is_demo: boolean;
}
export interface StorePoint { period_start: string; orders: number; units: number; gross_sales: number; refunds: number; net_sales: number; avg_order_value: number | null }
export interface StoreSeries { currency: string; interval: string; range: DateRange; points: StorePoint[]; is_demo: boolean }
export interface StoreProduct {
  id: string | null; title: string; status: string | null; vendor: string | null; product_type: string | null; inventory: number | null;
  price_min_cents: number | null; price_max_cents: number | null; units: number; refunded_units: number; revenue_cents: number; orders: number;
}
export interface StoreProductPage { currency: string; range: DateRange; items: StoreProduct[]; total: number; limit: number; offset: number; is_demo: boolean }
export interface StoreOrder {
  id: string; order_number: string; occurred_at: string; total_cents: number; refunded_cents: number; currency: string; item_count: number;
  financial_status: string | null; fulfillment_status: string | null; channel: string | null; is_cancelled: boolean;
  customer: { id: string | null; name: string | null; email: string | null } | null;
}
export interface StoreOrderPage { items: StoreOrder[]; next_cursor: string | null }

// ── channel (YouTube) ────────────────────────────────────────
export interface ChannelTotals { views: number; watch_hours: number; subs_gained: number; subs_lost: number; net_subs: number; revenue_cents: number | null; days_with_data: number }
export interface ChannelInfo {
  id: string; title: string; handle: string | null; thumbnail_url: string | null; subscribers: number | null; subscribers_hidden: boolean;
  total_views: number | null; videos: number | null; revenue_enabled: boolean; currency: string | null; stats_at: string | null;
}
export interface ChannelSummary {
  channels: { id: string; title: string; handle: string | null }[]; channel: ChannelInfo | null; range: DateRange; comparison: Comparison | null;
  current: ChannelTotals | null; previous: ChannelTotals | null; change: Record<string, number | null> | null;
  data_through: string | null; data_from: string | null; status: ProviderStatus; is_demo: boolean;
}
export interface ChannelPoint { period_start: string; views: number; watch_hours: number; subs_gained: number; subs_lost: number; net_subs: number; revenue_cents: number | null; subscribers: number | null }
export interface ChannelSeries { interval: string; range: DateRange; points: ChannelPoint[]; subscribers_estimated: boolean; currency: string | null; is_demo: boolean }

// ── banking (Barclays) ───────────────────────────────────────
export interface BankAccount {
  id: string; name: string | null; institution: string | null; account_type: string | null; mask: string | null; currency: string;
  balance_cents: number | null; available_cents: number | null; balance_type: string | null; balance_at: string | null;
}
export interface BankSummary {
  accounts: BankAccount[];
  balances: { currency: string; balance_cents: number | null; available_cents: number | null; accounts: number }[];
  flow: { currency: string; money_in_cents: number; money_out_cents: number; net_cents: number; transactions: number }[];
  range: DateRange; has_transactions: boolean; status: ProviderStatus; is_demo: boolean;
}
export interface BankPoint { period_start: string; money_in_cents: number; money_out_cents: number; net_cents: number; transactions: number; balance_cents: number }
export interface BankSeries { currency: string; interval: string; range: DateRange; points: BankPoint[]; balance_estimated: boolean; is_demo: boolean }
export interface BankTransaction {
  id: string; account_id: string; account_name: string | null; account_mask: string | null; amount_cents: number; currency: string;
  booked_at: string; value_date: string | null; description: string | null; counterparty: string | null; reference: string | null;
}
export interface BankTransactionPage { items: BankTransaction[]; next_cursor: string | null }

// ── development (GitHub) ─────────────────────────────────────
export interface DevTotals {
  deployments: number; successful_deployments: number; failed_deployments: number; deploy_success_rate_pct: number | null; deploys_per_week: number;
  avg_deploy_seconds: number | null; last_deploy_at: string | null; last_failure_at: string | null;
  builds: number; successful_builds: number; failed_builds: number; build_success_rate_pct: number | null; avg_build_seconds: number | null;
  commits: number; prs_opened: number; prs_merged: number; releases: number; contributors: number; avg_merge_hours: number | null;
}
export interface DevSummary {
  range: DateRange; comparison: Comparison | null; current: DevTotals; previous: DevTotals | null; change: Record<string, number | null> | null;
  repositories: { id: string; full_name: string }[]; has_data: boolean; status: ProviderStatus; is_demo: boolean;
}
export interface DevPoint { period_start: string; deployments: number; failed_deployments: number; builds: number; failed_builds: number; commits: number; prs_merged: number; releases: number }
export interface DevSeries { interval: string; range: DateRange; points: DevPoint[]; is_demo: boolean }
export type RunStatus = "queued" | "in_progress" | "successful" | "failed" | "cancelled";
export interface DeploymentRow {
  id: string; kind: "deploy" | "build"; repository: { id: string; full_name: string }; environment: string | null; workflow_name: string | null; branch: string | null;
  commit_sha: string | null; commit_message: string | null; triggered_by: string | null; status: RunStatus; at: string; queued_at: string | null;
  started_at: string | null; completed_at: string | null; duration_seconds: number | null; failure_message: string | null; run_url: string | null;
}
export interface DeploymentPage { items: DeploymentRow[]; next_cursor: string | null }
export type ActivityType = "commit" | "pull_request_opened" | "pull_request_merged" | "release";
export interface ActivityRow { id: string; type: ActivityType; actor: string | null; ref: string | null; external_id: string; occurred_at: string; title: string | null; url: string | null; repository: { id: string; full_name: string } }
export interface ActivityPage { items: ActivityRow[]; next_cursor: string | null }
export interface RepositoryRow {
  id: string; full_name: string; html_url: string | null; default_branch: string | null; is_private: boolean; is_archived: boolean; tracking_enabled: boolean;
  pushed_at: string | null; deployments_30d: number; failed_builds_30d: number; commits_30d: number;
}
export interface RepositoryList { items: RepositoryRow[]; is_demo: boolean }

// ── team and account ─────────────────────────────────────────
export type Role = "owner" | "admin" | "member" | "viewer";
export interface Member { user_id: string; email: string; role: Role; joined_at: string; is_you: boolean }
export interface Invite { id: string; email: string; role: Exclude<Role, "owner">; created_at: string; expires_at: string; expired: boolean }
/** What making an invitation returns. The token is in the link and is shown only now; BLOOM keeps nothing but a fingerprint of it. */
export interface CreatedInvite { id: string; email: string; role: Exclude<Role, "owner">; expires_at: string; token: string }
export interface InvitePreview { workspace_name: string; role: Exclude<Role, "owner">; invited_by: string | null; invited_email: string; matches_you: boolean; already_member: boolean }
