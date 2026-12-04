// The sync engine. A provider only has to say how to fetch and map its data; this file handles everything around that:
// one sync at a time per connection, a time budget per call, resuming a long first import across calls, remembering
// where it got to, and what to do when a provider says no.
//
//   provider.sync(ctx, job) -> { done, cursor, stats, settings?, progress?, display_name? }
//     done:false means "more to fetch": the cursor is saved and the next call carries on from it.

import { AuthError, ConfigError, HttpError, RateLimitError, publicMessage } from "./errors.js";
import { getProvider } from "./providers.js";
import { makeBudget } from "./util.js";

export const SYNC_BUDGET_MS = 40_000;
/** Serverless functions here last at most 60 s, so a run still "running" after this has been cut off. */
export const STALE_RUN_SECONDS = 120;

/** Where synced data is written: always through the database's ingest functions, scoped to one connection. */
export function makeSink(ctx, integration) {
  const base = { p_ws: integration.workspace_id, p_integration: integration.id };
  return {
    revenue: (source, data) => ctx.db.rpc("ingest_revenue", { ...base, p_source: source, p_data: data }),
    commerce: (source, data) => ctx.db.rpc("ingest_commerce", { ...base, p_source: source, p_data: data }),
    engineering: (data) => ctx.db.rpc("ingest_engineering", { ...base, p_data: data }),
    channel: (data) => ctx.db.rpc("ingest_channel", { ...base, p_data: data }),
    bank: (data) => ctx.db.rpc("ingest_bank", { ...base, p_data: data }),
    /** Which of these provider customer ids BLOOM has not stored yet. */
    missingCustomers: async (source, ids) => (await ctx.db.rpc("svc_missing_customers", { p_ws: integration.workspace_id, p_source: source, p_ids: ids })) ?? [],
  };
}

const aadFor = (integrationId) => `integration:${integrationId}`;

/** Decrypts what a provider needs to call its API. A wrong key (or a tampered row) means the person has to reconnect. */
export function readCredentials(ctx, integration, token) {
  if (!token) throw new AuthError("BLOOM has no saved credentials for this connection. Reconnect it.");
  try {
    return ctx.vault.decryptJson(token, aadFor(integration.id));
  } catch (e) {
    if (e instanceof ConfigError) throw e;
    throw new AuthError("BLOOM can't read the saved credentials for this connection (the encryption key may have changed). Reconnect it.");
  }
}

/** Encrypts and stores credentials (and, when given, when they stop working). */
export async function writeCredentials(ctx, integrationId, credentials, { expiresAt, webhookSecret } = {}) {
  await ctx.db.rpc("svc_save_secrets", {
    p_integration: integrationId,
    p_credentials: ctx.vault.encryptJson(credentials, aadFor(integrationId)),
    p_webhook: webhookSecret ? ctx.vault.encrypt(webhookSecret, `${aadFor(integrationId)}:webhook`) : null,
  });
  if (expiresAt !== undefined) await ctx.db.rpc("svc_set_integration", { p_integration: integrationId, p_patch: { expires_at: expiresAt } });
}

/** Seconds until a connection may sync again (0 = now). A catch-up that is part-way through is never held back. */
export function secondsUntilDue(integration, provider, { force, nowMs }) {
  const cursor = integration.sync_cursor ?? {};
  if (cursor.not_before && nowMs < cursor.not_before) return Math.ceil((cursor.not_before - nowMs) / 1000);
  if (cursor.done === false) return 0;
  const last = integration.last_synced_at ? Date.parse(integration.last_synced_at) : 0;
  const every = (force ? provider.intervals.manual : provider.intervals.auto) * 1000;
  const wait = last + every - nowMs;
  return wait > 0 ? Math.ceil(wait / 1000) : 0;
}

const stamp = (ctx) => new Date(ctx.now()).toISOString();

/**
 * Runs one step of a connection's sync.
 * Never throws for a provider problem (that is reported in the result); throws HttpError if the connection doesn't exist.
 * @returns {Promise<{ ran: boolean, skipped?: string, retry_in?: number, done?: boolean, ok?: boolean, error?: string, needs_reconnect?: boolean, stats?: object, run_id?: string }>}
 */
export async function runSync(ctx, integrationId, { kind = "scheduled", force = false, budgetMs = SYNC_BUDGET_MS, workspaceId } = {}) {
  const row = await ctx.db.rpc("svc_get_integration", { p_integration: integrationId });
  const integration = row?.integration;
  if (!integration || (workspaceId && integration.workspace_id !== workspaceId)) throw new HttpError(404, "not_found", "That connection doesn't exist.");
  if (integration.status === "disconnected") throw new HttpError(409, "disconnected", "That connection has been disconnected.");
  if (integration.status !== "connected") return { ran: false, skipped: "needs_reconnect", needs_reconnect: true, done: true };

  const provider = getProvider(integration.provider);
  const wait = secondsUntilDue(integration, provider, { force: force || kind === "connect", nowMs: ctx.now() });
  if (wait > 0) return { ran: false, skipped: integration.sync_cursor?.not_before && ctx.now() < integration.sync_cursor.not_before ? "rate_limited" : "fresh", retry_in: wait, done: integration.sync_cursor?.done !== false };

  const started = await ctx.db.rpc("svc_start_sync", {
    p_integration: integration.id,
    p_kind: !integration.last_synced_at && (kind === "scheduled" || kind === "manual") ? "backfill" : kind,
    p_stale_seconds: STALE_RUN_SECONDS,
  });
  if (!started?.started) return { ran: false, skipped: "already_running", retry_in: 5, done: false };
  const runId = started.run_id;

  const before = integration.sync_cursor ?? {};
  const finish = (status, stats, error) => ctx.db.rpc("svc_finish_sync", { p_run: runId, p_status: status, p_stats: stats ?? {}, p_error: error ?? null });

  try {
    const credentials = readCredentials(ctx, integration, row.credentials);
    const result = await provider.sync(ctx, {
      integration,
      credentials,
      cursor: before,
      kind,
      budget: makeBudget(budgetMs, ctx.now),
      sink: makeSink(ctx, integration),
      saveCredentials: (next, opts) => writeCredentials(ctx, integration.id, next, opts),
    });
    const done = result.done !== false;
    const patch = {
      status: "connected",
      last_error: "",
      sync_cursor: { ...(result.cursor ?? {}), done, progress: done ? null : (result.progress ?? before.progress ?? null) },
    };
    if (done) patch.last_synced_at = stamp(ctx);
    if (result.settings) patch.settings = result.settings;
    if (result.display_name) patch.display_name = result.display_name;
    await ctx.db.rpc("svc_set_integration", { p_integration: integration.id, p_patch: patch });
    await finish(done ? "succeeded" : "partial", result.stats, null);
    return { ran: true, ok: true, done, stats: result.stats ?? {}, run_id: runId };
  } catch (e) {
    return await failed(ctx, integration, before, runId, e, finish);
  }
}

async function failed(ctx, integration, before, runId, e, finish) {
  if (e instanceof AuthError) {
    const message = publicMessage(e);
    await safely(() => ctx.db.rpc("svc_set_integration", { p_integration: integration.id, p_patch: { status: "error", last_error: message } }));
    await safely(() => finish("failed", {}, message));
    return { ran: true, ok: false, done: true, error: message, needs_reconnect: true, run_id: runId };
  }
  if (e instanceof RateLimitError) {
    const seconds = Math.max(5, Math.min(e.retryAfterSec ?? 60, 3600));
    const message = `${integration.provider} asked BLOOM to slow down. Syncing continues in ${Math.ceil(seconds / 60) || 1} min.`;
    await safely(() => ctx.db.rpc("svc_set_integration", { p_integration: integration.id, p_patch: { sync_cursor: { ...before, done: false, not_before: ctx.now() + seconds * 1000 } } }));
    await safely(() => finish("partial", {}, message));
    return { ran: true, ok: true, done: false, rate_limited: true, retry_in: seconds, run_id: runId };
  }
  const message = e instanceof ConfigError ? publicMessage(e) : publicMessage(e, "The sync failed. BLOOM will try again shortly.");
  ctx.log("error", "sync failed", { provider: integration.provider, integration: integration.id, error: String(e?.message ?? e).slice(0, 300) });
  await safely(() => ctx.db.rpc("svc_set_integration", { p_integration: integration.id, p_patch: { last_error: message } }));
  await safely(() => finish("failed", {}, message));
  return { ran: true, ok: false, done: false, error: message, run_id: runId };
}

async function safely(fn) {
  try {
    await fn();
  } catch {
    /* the original problem is what matters */
  }
}

/**
 * Steps every due connection (never synced, stale, or part-way through a first import) until the time budget is spent.
 * Used by the daily cron, an optional external scheduler, and "refresh when someone opens BLOOM".
 */
export async function runDue(ctx, { limit = 25, budgetMs = 50_000 } = {}) {
  const budget = makeBudget(budgetMs, ctx.now);
  const due = (await ctx.db.rpc("svc_due_integrations", { p_limit: limit, p_stale_seconds: 600 })) ?? [];
  const results = [];
  for (const d of due) {
    if (budget.expired(8_000)) {
      results.push({ id: d.id, provider: d.provider, skipped: "out_of_time" });
      continue;
    }
    try {
      const r = await runSync(ctx, d.id, { kind: "scheduled", budgetMs: Math.min(25_000, budget.left() - 4_000) });
      results.push({ id: d.id, provider: d.provider, ...r });
    } catch (e) {
      results.push({ id: d.id, provider: d.provider, error: publicMessage(e) });
    }
  }
  return results;
}

/** Steps this workspace's connections that are due (used when someone opens BLOOM): a few seconds each, in parallel. */
export async function refreshWorkspace(ctx, workspaceId, { budgetMs = 25_000 } = {}) {
  const list = (await ctx.db.rpc("svc_workspace_integrations", { p_ws: workspaceId })) ?? [];
  const now = ctx.now();
  const due = [];
  for (const i of list) {
    const row = { sync_cursor: i.needs_continue ? { done: false } : {}, last_synced_at: i.last_synced_at };
    if (secondsUntilDue(row, getProvider(i.provider), { force: false, nowMs: now }) === 0) due.push(i);
  }
  return Promise.all(due.map(async (i) => {
    try {
      return { id: i.id, provider: i.provider, ...(await runSync(ctx, i.id, { kind: "scheduled", budgetMs, workspaceId })) };
    } catch (e) {
      return { id: i.id, provider: i.provider, ran: false, error: publicMessage(e) };
    }
  }));
}
