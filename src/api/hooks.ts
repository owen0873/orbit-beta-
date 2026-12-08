import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, del, get, post, type Query } from "./client";
import { connectProvider, disconnectIntegration, errorReason, getCatalog, syncIntegration, type ProviderId } from "./server";
import type * as T from "./types";
import type { Filters } from "../lib/useFilters";

const W = (id: string) => `/workspaces/${id}`;

/** Query params shared by the revenue + customer endpoints. */
export function rangeQuery(f: Filters, extra: Query = {}): Query {
  return { from: f.from, to: f.to, compare: f.compare, currency: f.currency, source: f.source, product: f.product, ...extra };
}
const keep = { placeholderData: keepPreviousData, staleTime: 30_000 } as const;

// ── workspaces ───────────────────────────────────────────────
export const useWorkspaces = () => useQuery({ queryKey: ["workspaces"], queryFn: () => get<T.Workspace[]>("/workspaces"), staleTime: 60_000 });
export function useCreateWorkspace() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (name: string) => post<T.Workspace>("/workspaces", { name }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["workspaces"] }),
  });
}
/** A separate workspace full of clearly labelled sample data (read-only, banner on every page). */
export function useCreateDemoWorkspace() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => post<T.Workspace>("/workspaces/demo"),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["workspaces"] }),
  });
}
export function useDeleteDemoWorkspace() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => del(`/workspaces/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["workspaces"] }),
  });
}

// ── integrations ─────────────────────────────────────────────
/** What this server can connect, and how (from the BLOOM server). */
export const useCatalog = () => useQuery({ queryKey: ["catalog"], queryFn: ({ signal }) => getCatalog(signal), staleTime: 5 * 60_000, retry: false });
export const useIntegrations = (ws: string) =>
  useQuery({
    queryKey: ["integrations", ws],
    queryFn: () => get<T.Integration[]>(`${W(ws)}/integrations`),
    // while an import is under way the page keeps itself current
    refetchInterval: (q) => (q.state.data?.some((i) => i.status === "pending" || i.syncing || (i.needs_continue && i.status === "connected")) ? 4000 : false),
  });
export const useSyncRuns = (ws: string, id: string | undefined) =>
  useQuery({
    queryKey: ["sync-runs", ws, id], enabled: !!id,
    queryFn: () => get<T.SyncRun[]>(`${W(ws)}/integrations/${id}/sync-runs`),
    refetchInterval: (q) => (q.state.data?.some((r) => r.status === "running") ? 3000 : false),
  });
/** Everything that shows synced data, so a finished sync refreshes the pages. (Not the workspace list, the catalog or the news.) */
export const invalidateData = (qc: ReturnType<typeof useQueryClient>) =>
  qc.invalidateQueries({ predicate: (q) => !["workspaces", "catalog", "news"].includes(String(q.queryKey[0])) });

export function useConnect(ws: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { provider: ProviderId; method: string; fields: Record<string, string> }) => connectProvider({ workspace_id: ws, ...v }),
    onSuccess: (r) => { if ("status" in r) void invalidateData(qc); },
  });
}
export function useSyncNow(ws: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => syncIntegration(ws, id),
    onSettled: () => { void invalidateData(qc); },
  });
}
export function useDisconnect(ws: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: { id: string; deleteData: boolean }): Promise<{ viaServer: boolean }> => {
      try {
        await disconnectIntegration(ws, v.id, v.deleteData);
        return { viaServer: true };
      } catch (e) {
        // If the server can't be reached the database can still forget the connection; the provider's own access then has to be removed by hand.
        if (errorReason(e) === "no_server" || (e instanceof ApiError && e.status === 0)) {
          await del(`${W(ws)}/integrations/${v.id}`, { delete_data: v.deleteData });
          return { viaServer: false };
        }
        throw e;
      }
    },
    onSuccess: () => { void qc.invalidateQueries(); },
  });
}

// ── revenue ──────────────────────────────────────────────────
export const useRevenueSummary = (ws: string, f: Filters) =>
  useQuery({ queryKey: ["rev-summary", ws, f], queryFn: ({ signal }) => get<T.RevenueSummary>(`${W(ws)}/revenue/summary`, rangeQuery(f), signal), ...keep });
export const useRevenueSeries = (ws: string, f: Filters, interval: string, enabled = true) =>
  useQuery({ queryKey: ["rev-series", ws, f, interval], enabled, queryFn: ({ signal }) => get<T.Timeseries>(`${W(ws)}/revenue/timeseries`, rangeQuery(f, { interval, compare: undefined }), signal), ...keep });
export const useRevenueBreakdown = (ws: string, f: Filters, by: string) =>
  useQuery({ queryKey: ["rev-breakdown", ws, f, by], queryFn: ({ signal }) => get<T.Breakdown>(`${W(ws)}/revenue/breakdown`, rangeQuery(f, { by, compare: undefined }), signal), ...keep });
export const useMrrHistory = (ws: string, currency?: string, source?: string) =>
  useQuery({ queryKey: ["mrr-history", ws, currency], queryFn: ({ signal }) => get<T.MrrHistory>(`${W(ws)}/revenue/mrr-history`, { months: 12, currency, source }, signal), ...keep });
export const useForecast = (ws: string, currency?: string) =>
  useQuery({ queryKey: ["forecast", ws, currency], queryFn: ({ signal }) => get<T.Forecast>(`${W(ws)}/revenue/forecast`, { months: 3, currency }, signal), ...keep });
/** One page of transactions. The table reads 25 at a time; "Export CSV" reads 100. */
export const fetchTransactionsPage = (ws: string, f: Filters, p: { q?: string; type?: string; status?: string }, cursor?: string, limit = 25, signal?: AbortSignal) =>
  get<T.TransactionPage>(`${W(ws)}/revenue/transactions`, { from: f.from, to: f.to, currency: f.currency, source: f.source, product: f.product, ...p, limit, cursor }, signal);
export function useTransactions(ws: string, f: Filters, p: { q?: string; type?: string; status?: string }) {
  return useInfiniteQuery({
    queryKey: ["transactions", ws, f.from, f.to, f.currency, f.source, f.product, p],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => fetchTransactionsPage(ws, f, p, pageParam, 25, signal),
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    placeholderData: keepPreviousData,
  });
}
export const useTransaction = (ws: string, id: string | null) =>
  useQuery({ queryKey: ["transaction", ws, id], enabled: !!id, queryFn: () => get<T.TransactionDetail>(`${W(ws)}/revenue/transactions/${id}`) });
export const useExpenses = (ws: string, f: Filters) =>
  useQuery({ queryKey: ["expenses", ws, f.from, f.to], queryFn: () => get<T.Expense[]>(`${W(ws)}/expenses`, { from: f.from, to: f.to, limit: 100 }) });
export function useAddExpense(ws: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (b: T.ExpenseCreate) => post<T.Expense>(`${W(ws)}/expenses`, b),
    onSuccess: () => { for (const k of ["expenses", "rev-summary", "rev-series"]) qc.invalidateQueries({ queryKey: [k] }); },
  });
}
export function useDeleteExpense(ws: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => del(`${W(ws)}/expenses/${id}`),
    onSuccess: () => { for (const k of ["expenses", "rev-summary", "rev-series"]) qc.invalidateQueries({ queryKey: [k] }); },
  });
}

// ── customers ────────────────────────────────────────────────
const C = (ws: string) => `${W(ws)}/customers`;
export const useCustomerSummary = (ws: string, f: Filters) =>
  useQuery({ queryKey: ["cust-summary", ws, f], queryFn: ({ signal }) => get<T.CustomerSummary>(`${C(ws)}/summary`, rangeQuery(f, { source: undefined, product: undefined }), signal), ...keep });
export const useCustomerGrowth = (ws: string, f: Filters, interval: string) =>
  useQuery({ queryKey: ["cust-growth", ws, f.from, f.to, interval], queryFn: ({ signal }) => get<T.CustomerGrowth>(`${C(ws)}/growth`, { from: f.from, to: f.to, interval }, signal), ...keep });
export const useNewVsReturning = (ws: string, f: Filters, interval: string) =>
  useQuery({ queryKey: ["cust-nvr", ws, f.from, f.to, interval], queryFn: ({ signal }) => get<T.NewVsReturning>(`${C(ws)}/new-vs-returning`, { from: f.from, to: f.to, interval }, signal), ...keep });
export const useRetention = (ws: string) =>
  useQuery({ queryKey: ["cust-retention", ws], queryFn: ({ signal }) => get<T.Retention>(`${C(ws)}/retention`, { months: 12 }, signal), staleTime: 60_000 });
export const useSegments = (ws: string, by: "status" | "value", currency?: string) =>
  useQuery({ queryKey: ["cust-segments", ws, by, currency], queryFn: ({ signal }) => get<T.Segments>(`${C(ws)}/segments`, { by, currency }, signal), ...keep });
export interface CustomerListParams { q?: string; status?: string; sort: string; order: "asc" | "desc"; currency?: string; min_spend?: number; inactive_days?: number; limit: number; offset: number }
export const fetchCustomersPage = (ws: string, p: CustomerListParams, signal?: AbortSignal) => get<T.CustomerPage>(C(ws), p as unknown as Query, signal);
export const useCustomers = (ws: string, p: CustomerListParams) =>
  useQuery({ queryKey: ["customers", ws, p], queryFn: ({ signal }) => fetchCustomersPage(ws, p, signal), placeholderData: keepPreviousData });
export const useCustomer = (ws: string, id: string | null) =>
  useQuery({ queryKey: ["customer", ws, id], enabled: !!id, queryFn: () => get<T.CustomerProfile>(`${C(ws)}/${id}`) });

// ── store (Shopify) ──────────────────────────────────────────
const dated = (f: Filters, extra: Query = {}): Query => ({ from: f.from, to: f.to, ...extra });
export const useStoreSummary = (ws: string, f: Filters) =>
  useQuery({ queryKey: ["store-summary", ws, f.from, f.to, f.compare, f.currency], queryFn: ({ signal }) => get<T.StoreSummary>(`${W(ws)}/store/summary`, dated(f, { compare: f.compare, currency: f.currency }), signal), ...keep });
export const useStoreSeries = (ws: string, f: Filters, interval: string, enabled = true) =>
  useQuery({ queryKey: ["store-series", ws, f.from, f.to, f.currency, interval], enabled, queryFn: ({ signal }) => get<T.StoreSeries>(`${W(ws)}/store/timeseries`, dated(f, { interval, currency: f.currency }), signal), ...keep });
export interface ProductListParams { q?: string; sort: "revenue" | "units" | "title" | "inventory"; limit: number; offset: number }
export const useStoreProducts = (ws: string, f: Filters, p: ProductListParams, enabled = true) =>
  useQuery({ queryKey: ["store-products", ws, f.from, f.to, f.currency, p], enabled, queryFn: ({ signal }) => get<T.StoreProductPage>(`${W(ws)}/store/products`, dated(f, { currency: f.currency, ...p }), signal), placeholderData: keepPreviousData });
export const fetchStoreOrdersPage = (ws: string, f: Filters, p: { q?: string; status?: string }, cursor?: string, limit = 25, signal?: AbortSignal) =>
  get<T.StoreOrderPage>(`${W(ws)}/store/orders`, dated(f, { currency: f.currency, ...p, limit, cursor }), signal);
export function useStoreOrders(ws: string, f: Filters, p: { q?: string; status?: string }, enabled = true) {
  return useInfiniteQuery({
    queryKey: ["store-orders", ws, f.from, f.to, f.currency, p], enabled,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => fetchStoreOrdersPage(ws, f, p, pageParam, 25, signal),
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    placeholderData: keepPreviousData,
  });
}

// ── channel (YouTube) ────────────────────────────────────────
export const useChannelSummary = (ws: string, f: Filters, channel?: string) =>
  useQuery({ queryKey: ["channel-summary", ws, f.from, f.to, f.compare, channel], queryFn: ({ signal }) => get<T.ChannelSummary>(`${W(ws)}/channel/summary`, dated(f, { compare: f.compare, channel }), signal), ...keep });
export const useChannelSeries = (ws: string, f: Filters, interval: string, channel?: string) =>
  useQuery({ queryKey: ["channel-series", ws, f.from, f.to, interval, channel], queryFn: ({ signal }) => get<T.ChannelSeries>(`${W(ws)}/channel/timeseries`, dated(f, { interval, channel }), signal), ...keep });

// ── banking (Barclays) ───────────────────────────────────────
export const useBankSummary = (ws: string, f: Filters, enabled = true) =>
  useQuery({ queryKey: ["bank-summary", ws, f.from, f.to], enabled, retry: false, queryFn: ({ signal }) => get<T.BankSummary>(`${W(ws)}/bank/summary`, dated(f), signal), ...keep });
export const useBankSeries = (ws: string, f: Filters, interval: string, p: { currency?: string; account?: string }, enabled = true) =>
  useQuery({ queryKey: ["bank-series", ws, f.from, f.to, interval, p], enabled, retry: false, queryFn: ({ signal }) => get<T.BankSeries>(`${W(ws)}/bank/timeseries`, dated(f, { interval, ...p }), signal), ...keep });
export const fetchBankTransactionsPage = (ws: string, f: Filters, p: { q?: string; direction?: string; account?: string }, cursor?: string, limit = 25, signal?: AbortSignal) =>
  get<T.BankTransactionPage>(`${W(ws)}/bank/transactions`, dated(f, { currency: f.currency, ...p, limit, cursor }), signal);
export function useBankTransactions(ws: string, f: Filters, p: { q?: string; direction?: string; account?: string }, enabled = true) {
  return useInfiniteQuery({
    queryKey: ["bank-transactions", ws, f.from, f.to, f.currency, p], enabled, retry: false,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => fetchBankTransactionsPage(ws, f, p, pageParam, 25, signal),
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    placeholderData: keepPreviousData,
  });
}

// ── development (GitHub) ─────────────────────────────────────
export const useDevSummary = (ws: string, f: Filters, repo?: string) =>
  useQuery({ queryKey: ["dev-summary", ws, f.from, f.to, f.compare, repo], queryFn: ({ signal }) => get<T.DevSummary>(`${W(ws)}/dev/summary`, dated(f, { compare: f.compare, repo }), signal), ...keep });
export const useDevSeries = (ws: string, f: Filters, interval: string, repo?: string) =>
  useQuery({ queryKey: ["dev-series", ws, f.from, f.to, interval, repo], queryFn: ({ signal }) => get<T.DevSeries>(`${W(ws)}/dev/timeseries`, dated(f, { interval, repo }), signal), ...keep });
export function useDeployments(ws: string, f: Filters, p: { kind?: string; status?: string; repo?: string; q?: string }) {
  return useInfiniteQuery({
    queryKey: ["deployments", ws, f.from, f.to, p],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => get<T.DeploymentPage>(`${W(ws)}/dev/deployments`, dated(f, { ...p, limit: 25, cursor: pageParam }), signal),
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    placeholderData: keepPreviousData,
  });
}
export function useDevActivity(ws: string, f: Filters, p: { type?: string; repo?: string; q?: string }) {
  return useInfiniteQuery({
    queryKey: ["dev-activity", ws, f.from, f.to, p],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => get<T.ActivityPage>(`${W(ws)}/dev/activity`, dated(f, { ...p, limit: 25, cursor: pageParam }), signal),
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    placeholderData: keepPreviousData,
  });
}
export const useRepositories = (ws: string, enabled = true) => useQuery({ queryKey: ["repositories", ws], enabled, queryFn: () => get<T.RepositoryList>(`${W(ws)}/dev/repositories`), staleTime: 30_000 });
export function useSetTracking(ws: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { id: string; enabled: boolean }) => post<void>(`${W(ws)}/dev/repositories/${v.id}/tracking`, { enabled: v.enabled }),
    onSuccess: () => { void invalidateData(qc); },
  });
}

// ── team, workspace settings and the account ─────────────────
export const useMembers = (ws: string) => useQuery({ queryKey: ["members", ws], queryFn: () => get<T.Member[]>(`${W(ws)}/members`), staleTime: 15_000 });
/** Open invitations (owners and admins only, so it stays off for everyone else). */
export const useInvites = (ws: string, enabled: boolean) => useQuery({ queryKey: ["invites", ws], enabled, queryFn: () => get<T.Invite[]>(`${W(ws)}/invites`) });

function useTeamMutation<V, R = unknown>(ws: string, fn: (v: V) => Promise<R>, keys: string[] = ["members", "invites"]) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSuccess: () => { for (const k of keys) void qc.invalidateQueries({ queryKey: [k, ws] }); } });
}
export const useCreateInvite = (ws: string) => useTeamMutation(ws, (v: { email: string; role: T.Invite["role"] }) => post<T.CreatedInvite>(`${W(ws)}/invites`, v));
export const useRevokeInvite = (ws: string) => useTeamMutation(ws, (id: string) => del(`${W(ws)}/invites/${id}`));
export const useSetMemberRole = (ws: string) => useTeamMutation(ws, (v: { user_id: string; role: T.Invite["role"] }) => post<void>(`${W(ws)}/members/${v.user_id}/role`, { role: v.role }));
export const useRemoveMember = (ws: string) => useTeamMutation(ws, (user_id: string) => del(`${W(ws)}/members/${user_id}`));

export function useTransferOwnership(ws: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (user_id: string) => post<void>(`${W(ws)}/transfer`, { user_id }),
    onSuccess: () => { void qc.invalidateQueries(); }, // everyone's role changed, including this person's own
  });
}
export function useLeaveWorkspace(ws: string) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: () => post<void>(`${W(ws)}/leave`), onSuccess: () => { qc.removeQueries({ predicate: (q) => q.queryKey[1] === ws }); void qc.invalidateQueries({ queryKey: ["workspaces"] }); } });
}
export function useRenameWorkspace(ws: string) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (name: string) => post<T.Workspace>(`${W(ws)}/rename`, { name }), onSuccess: () => { void qc.invalidateQueries({ queryKey: ["workspaces"] }); } });
}
/**
 * Deletes a real workspace. Its connections are switched off through the BLOOM server first (which also asks each service
 * to cut BLOOM off and deletes what was imported); if that can't be done nothing is deleted, so no service is left trusting
 * credentials that BLOOM no longer holds.
 */
export function useDeleteWorkspace(ws: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      const live = (await get<T.Integration[]>(`${W(ws)}/integrations`)).filter((i) => i.status !== "disconnected");
      for (const i of live) {
        try {
          await disconnectIntegration(ws, i.id, true);
        } catch (e) {
          const why = e instanceof Error ? e.message : "Try again in a moment.";
          throw new ApiError(e instanceof ApiError ? e.status : 500, `Couldn't disconnect ${i.display_name || i.provider} first, so nothing was deleted. ${why}`, e);
        }
      }
      await post<void>(`${W(ws)}/delete`);
    },
    onSuccess: () => { qc.removeQueries({ predicate: (q) => q.queryKey[1] === ws }); void qc.invalidateQueries({ queryKey: ["workspaces"] }); },
  });
}

/** What an invitation link is for (asked once the person is signed in). */
export const useInvitePreview = (token: string) =>
  useQuery({ queryKey: ["invite", token], queryFn: () => post<T.InvitePreview>("/invites/preview", { token }), retry: false, staleTime: Infinity, gcTime: 0 });
export function useAcceptInvite() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (token: string) => post<T.Workspace>("/invites/accept", { token }), onSuccess: () => { void qc.invalidateQueries({ queryKey: ["workspaces"] }); } });
}
export const useDeleteAccount = () => useMutation({ mutationFn: (email: string) => post<void>("/account/delete", { email }) });
