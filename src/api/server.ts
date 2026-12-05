/**
 * The BLOOM server (the functions in /api): connecting accounts, syncing, disconnecting.
 * It is the only part of the app that ever holds a provider's credentials. The browser sends its own sign-in token,
 * and gets back plain status: never a key, a token or a secret.
 */
import { supabase } from "../auth/supabase";
import { ApiError, handleUnauthorized } from "./client";

export type ProviderId = "stripe" | "shopify" | "github" | "youtube" | "barclays";

export interface FieldInfo {
  name: string;
  label: string;
  type: "text" | "password" | "select";
  placeholder?: string;
  autocomplete?: string;
  options?: { value: string; label: string }[];
}
export interface MethodInfo {
  id: string;
  kind: "fields" | "oauth";
  label: string;
  fields: FieldInfo[];
  steps: string[];
  note: string | null;
  /** false when this server lacks the settings (environment variables) that way of connecting needs */
  configured: boolean;
  missing: string[];
}
export interface ProviderInfo { id: ProviderId; label: string; intervals: { auto: number; manual: number }; methods: MethodInfo[] }
export interface Catalog { server: { ready: boolean; missing: string[] }; providers: ProviderInfo[] }

export type ConnectResult = { status: "connected"; integration_id: string } | { redirect_url: string };

/** What one sync step did. `done: false` means more is coming (a big first import is done in steps). */
export interface SyncResult {
  id?: string;
  provider?: string;
  ran: boolean;
  skipped?: "fresh" | "rate_limited" | "already_running" | "needs_reconnect";
  retry_in?: number;
  done?: boolean;
  ok?: boolean;
  error?: string;
  needs_reconnect?: boolean;
  rate_limited?: boolean;
  stats?: Record<string, number>;
}

/** Replaceable for tests. */
type Fetch = typeof fetch;
let fetchImpl: Fetch | null = null;
export function setServerFetch(f: Fetch | null) { fetchImpl = f; }

async function accessToken(): Promise<string> {
  const session = supabase ? (await supabase.auth.getSession()).data.session : null;
  if (!session?.access_token) throw new ApiError(401, "Your session has expired. Please sign in again.");
  return session.access_token;
}

export async function server<T>(method: "GET" | "POST", path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  let token: string;
  try {
    token = await accessToken();
  } catch (e) {
    handleUnauthorized();
    throw e;
  }
  let res: Response;
  try {
    res = await (fetchImpl ?? fetch)(`/api/integrations${path}`, {
      method,
      signal,
      headers: { accept: "application/json", authorization: `Bearer ${token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new ApiError(0, "Couldn't reach the BLOOM server. Check your connection and try again.");
  }
  // On a plain static host there is no /api, and the app's own page comes back instead of JSON.
  if (!(res.headers.get("content-type") ?? "").includes("application/json")) {
    throw new ApiError(404, "The BLOOM server isn't available here. Connecting accounts needs the server functions, which run on the deployed site and with npm run dev.", { reason: "no_server" });
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const e = (data as { error?: { message?: string; code?: string; reason?: string; missing?: string[] } } | null)?.error ?? {};
    if (res.status === 401) handleUnauthorized();
    throw new ApiError(res.status, e.message ?? "Something went wrong. Try again in a moment.", e);
  }
  return data as T;
}

/** The short code the server attached to a refusal (for example "bad_key"), if there was one. */
export const errorReason = (e: unknown): string | undefined => (e instanceof ApiError ? (e.detail as { reason?: string } | undefined)?.reason : undefined);
/** The settings a not-yet-configured server said it is missing. */
export const errorMissing = (e: unknown): string[] => (e instanceof ApiError ? (e.detail as { missing?: string[] } | undefined)?.missing ?? [] : []);

// Routes that need two parts are written as one ("connect__stripe"): Vercel only passes one path segment after /api/integrations/ to the function.
export const getCatalog = (signal?: AbortSignal) => server<Catalog>("GET", "/providers", undefined, signal);
export const connectProvider = (b: { workspace_id: string; provider: ProviderId; method: string; fields: Record<string, string> }) =>
  server<ConnectResult>("POST", `/connect__${b.provider}`, { workspace_id: b.workspace_id, method: b.method, fields: b.fields });
export const syncIntegration = (workspace_id: string, id: string) => server<SyncResult>("POST", `/sync__${id}`, { workspace_id });
export const refreshWorkspace = (workspace_id: string) => server<{ results: SyncResult[] }>("POST", "/refresh", { workspace_id });
export const disconnectIntegration = (workspace_id: string, id: string, delete_data: boolean) =>
  server<{ status: "disconnected" }>("POST", `/disconnect__${id}`, { workspace_id, delete_data });
