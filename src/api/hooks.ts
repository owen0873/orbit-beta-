import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { del, get, post, type Query } from "./client";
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
export const useIntegrations = (ws: string) =>
  useQuery({ queryKey: ["integrations", ws], queryFn: () => get<T.Integration[]>(`${W(ws)}/integrations`), refetchInterval: (q) => (q.state.data?.some((i) => i.status === "pending") ? 5000 : false) });
export const useSyncRuns = (ws: string, id: string | undefined) =>
  useQuery({
    queryKey: ["sync-runs", ws, id], enabled: !!id,
    queryFn: () => get<T.SyncRun[]>(`${W(ws)}/integrations/${id}/sync-runs`),
    refetchInterval: (q) => (q.state.data?.some((r) => r.status === "running") ? 3000 : false),
  });
export const useConnectStripe = (ws: string) => useMutation({ mutationFn: () => post<{ url: string }>(`${W(ws)}/integrations/stripe/connect`) });
export function useSyncIntegration(ws: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => post<unknown>(`${W(ws)}/integrations/${id}/sync`),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["sync-runs", ws] }); qc.invalidateQueries({ queryKey: ["integrations", ws] }); },
  });
}
export function useDisconnect(ws: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { id: string; deleteData: boolean }) => del(`${W(ws)}/integrations/${v.id}`, { delete_data: v.deleteData }),
    onSuccess: () => qc.invalidateQueries(),
  });
}

// ── revenue ──────────────────────────────────────────────────
export const useRevenueSummary = (ws: string, f: Filters) =>
  useQuery({ queryKey: ["rev-summary", ws, f], queryFn: ({ signal }) => get<T.RevenueSummary>(`${W(ws)}/revenue/summary`, rangeQuery(f), signal), ...keep });
export const useRevenueSeries = (ws: string, f: Filters, interval: string) =>
  useQuery({ queryKey: ["rev-series", ws, f, interval], queryFn: ({ signal }) => get<T.Timeseries>(`${W(ws)}/revenue/timeseries`, rangeQuery(f, { interval, compare: undefined }), signal), ...keep });
export const useRevenueBreakdown = (ws: string, f: Filters, by: string) =>
  useQuery({ queryKey: ["rev-breakdown", ws, f, by], queryFn: ({ signal }) => get<T.Breakdown>(`${W(ws)}/revenue/breakdown`, rangeQuery(f, { by, compare: undefined }), signal), ...keep });
export const useMrrHistory = (ws: string, currency?: string, source?: string) =>
  useQuery({ queryKey: ["mrr-history", ws, currency], queryFn: ({ signal }) => get<T.MrrHistory>(`${W(ws)}/revenue/mrr-history`, { months: 12, currency, source }, signal), ...keep });
export const useForecast = (ws: string, currency?: string) =>
  useQuery({ queryKey: ["forecast", ws, currency], queryFn: ({ signal }) => get<T.Forecast>(`${W(ws)}/revenue/forecast`, { months: 3, currency }, signal), ...keep });
export function useTransactions(ws: string, f: Filters, p: { q?: string; type?: string; status?: string }) {
  return useInfiniteQuery({
    queryKey: ["transactions", ws, f.from, f.to, f.currency, f.source, f.product, p],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      get<T.TransactionPage>(`${W(ws)}/revenue/transactions`, { from: f.from, to: f.to, currency: f.currency, source: f.source, product: f.product, ...p, limit: 25, cursor: pageParam }, signal),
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
export const useCustomers = (ws: string, p: CustomerListParams) =>
  useQuery({ queryKey: ["customers", ws, p], queryFn: ({ signal }) => get<T.CustomerPage>(C(ws), p as unknown as Query, signal), placeholderData: keepPreviousData });
export const useCustomer = (ws: string, id: string | null) =>
  useQuery({ queryKey: ["customer", ws, id], enabled: !!id, queryFn: () => get<T.CustomerProfile>(`${C(ws)}/${id}`) });
