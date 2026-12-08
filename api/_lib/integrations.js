// The integration endpoints: what BLOOM can connect, connecting, finishing OAuth sign-ins, syncing, disconnecting,
// provider webhooks and the scheduled refresh. Everything returns a standard Response so it runs the same on
// Vercel and in tests.

import { randomBytes } from "node:crypto";
import { hmacHex, safeEqual } from "./crypto.js";
import { dbErrorStatus } from "./db.js";
import { AuthError, ConfigError, ConnectError, DbError, HttpError, ProviderError, RateLimitError, publicMessage } from "./errors.js";
import { json, parseCookies, readJson, redirect, serializeCookie } from "./http.js";
import { getProvider, PROVIDERS } from "./providers.js";
import { makeSink, readCredentials, refreshWorkspace, runDue, runSync, writeCredentials } from "./sync.js";
import { missingCore } from "./config.js";

const OWNERS = ["owner", "admin"];
const cookieName = (provider) => `bloom_oauth_${provider}`;
const COOKIE_PATH = "/api/integrations";

// ---------------------------------------------------------------- catalog

/** What BLOOM can connect, and for each way of connecting: the form to show, and whether this server is set up for it. */
export function catalog(ctx) {
  const core = missingCore(ctx.config);
  return {
    server: { ready: core.length === 0, missing: core },
    providers: Object.values(PROVIDERS).map((p) => ({
      id: p.id,
      label: p.label,
      intervals: p.intervals,
      methods: p.methods.map((m) => {
        const missing = m.needs(ctx.config);
        return { id: m.id, kind: m.kind, label: m.label, fields: m.fields ?? [], steps: m.steps ?? [], note: m.note ?? null, configured: missing.length === 0, missing };
      }),
    })),
  };
}

// ---------------------------------------------------------------- shared pieces

const appBase = (ctx, request) => ctx.config.appUrl ?? new URL(request.url).origin;
// Vercel only hands this function a single path segment after /api/integrations/ (anything with a second "/" never reaches it),
// so the routes that need two parts are written as one, joined by "__": connect__stripe, callback__shopify, sync__<id>, disconnect__<id>.
const redirectUri = (ctx, request, provider) => `${appBase(ctx, request)}/api/integrations/callback__${provider}`;

const safeDecode = (s) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

/**
 * The route as a list of parts: ["providers"], ["connect", "stripe"], ["callback", "shopify"], [<id>, "sync"], [<id>, "disconnect"], ["refresh"].
 * Understands the one-segment form Vercel delivers (connect__stripe) and the two-segment form (connect/stripe) used by tests and local dev.
 */
export function routeParts(pathname) {
  const parts = pathname.replace(/^\/api\/integrations\/?/, "").split("/").filter(Boolean).map(safeDecode);
  if (parts.length !== 1) return parts;
  const m = /^(connect|callback|sync|disconnect)__(.+)$/.exec(parts[0]);
  if (!m) return parts;
  return m[1] === "sync" || m[1] === "disconnect" ? [m[2], m[1]] : [m[1], m[2]];
}

function appRedirect(ctx, request, workspaceId, params, cookies = []) {
  const path = workspaceId ? `/${workspaceId}/integrations` : "/integrations";
  return redirect(`${appBase(ctx, request)}${path}?${new URLSearchParams(params)}`, cookies);
}

/** Cookies are marked Secure whenever the request came over https (always, on Vercel); plain http only happens on localhost. */
const isHttps = (request) => new URL(request.url).protocol === "https:" || request.headers.get("x-forwarded-proto") === "https";
const cookieOptions = (request, maxAge) => ({ maxAge, path: COOKIE_PATH, secure: isHttps(request) });

function sanitizeFields(method, input) {
  const out = {};
  for (const f of method.fields ?? []) {
    const v = input?.[f.name];
    if (typeof v === "string") out[f.name] = v.trim().slice(0, 600);
  }
  return out;
}

function pickMethod(ctx, provider, id) {
  const method = provider.methods.find((m) => m.id === id) ?? (provider.methods.length === 1 ? provider.methods[0] : undefined);
  if (!method) throw new HttpError(400, "bad_method", "Choose how to connect.");
  const missing = method.needs(ctx.config);
  if (missing.length) throw new ConfigError(`${provider.label} isn't set up on this BLOOM server yet. Missing: ${missing.join(", ")}.`, missing);
  return method;
}

/** Stores a connection the provider described: the row, the encrypted credentials, a clean slate for syncing. */
async function saveConnection(ctx, workspaceId, provider, method, desc) {
  const row = await ctx.db.rpc("svc_upsert_integration", {
    p_ws: workspaceId,
    p_provider: provider.id,
    p_method: method.id,
    p_external_id: desc.external_id,
    p_display: desc.display_name ?? provider.label,
    p_settings: desc.settings ?? {},
    p_expires: desc.expires_at ?? null,
  });
  await writeCredentials(ctx, row.id, desc.credentials);
  await ctx.db.rpc("svc_set_integration", { p_integration: row.id, p_patch: { sync_cursor: {}, last_error: "", status: "connected" } });
  return row;
}

// ---------------------------------------------------------------- endpoints

async function connect(ctx, request, providerId) {
  ctx.requireCore();
  const user = await ctx.authenticate(request);
  const body = await readJson(request);
  await ctx.authorize(user, body.workspace_id, { roles: OWNERS });
  const provider = getProvider(providerId);
  const method = pickMethod(ctx, provider, body.method);
  const fields = sanitizeFields(method, body.fields);

  if (method.kind === "fields") {
    const desc = await provider.connect(ctx, { method: method.id, fields, workspaceId: body.workspace_id });
    const row = await saveConnection(ctx, body.workspace_id, provider, method, desc);
    return json({ status: "connected", integration_id: row.id });
  }

  const nonce = randomBytes(16).toString("base64url");
  const sign = (extra = {}) => ctx.vault.signState({ p: provider.id, m: method.id, w: body.workspace_id, u: user.id, n: nonce, ...extra }, 600, ctx.now());
  const { url } = await provider.oauthStart(ctx, { method: method.id, fields, redirectUri: redirectUri(ctx, request, provider.id), sign });
  return json({ redirect_url: url }, 200, { "set-cookie": serializeCookie(cookieName(provider.id), nonce, cookieOptions(request, 600)) });
}

/** Why a sign-in failed, as the short code the Integrations page knows how to explain. */
function reasonFor(e) {
  if (e instanceof ConnectError) return e.reason;
  if (e instanceof DbError && e.code === "OR409") return "account_in_use";
  if (e instanceof HttpError) return e.code === "demo_workspace" ? "demo_workspace" : "forbidden";
  if (e instanceof ConfigError) return "server_not_configured";
  if (e instanceof AuthError || e instanceof ProviderError || e instanceof RateLimitError) return "provider_error";
  return "failed";
}

async function callback(ctx, request, url, providerId) {
  const clear = serializeCookie(cookieName(providerId), "", cookieOptions(request, 0));
  const fail = (reason, workspaceId) => appRedirect(ctx, request, workspaceId, { error: reason, provider: providerId }, [clear]);
  if (!Object.hasOwn(PROVIDERS, providerId)) return fail("failed");
  try {
    ctx.requireCore();
  } catch {
    return fail("server_not_configured");
  }
  const query = Object.fromEntries(url.searchParams);
  const state = ctx.vault.verifyState(query.state, ctx.now());
  if (!state || state.p !== providerId) return fail("invalid_state");
  const nonce = parseCookies(request.headers.get("cookie"))[cookieName(providerId)];
  if (!nonce || !safeEqual(nonce, state.n)) return fail("invalid_state", state.w);

  const provider = getProvider(providerId);
  try {
    await ctx.authorize({ id: state.u }, state.w, { roles: OWNERS });
    const method = provider.methods.find((m) => m.id === state.m);
    if (!method) throw new ConnectError("failed", "Unknown way of connecting.");
    const sign = (extra = {}) => ctx.vault.signState({ p: provider.id, m: method.id, w: state.w, u: state.u, n: state.n, ...extra }, 600, ctx.now());
    const out = await provider.oauthFinish(ctx, { method: method.id, query, state, redirectUri: redirectUri(ctx, request, providerId), sign });
    if (out?.redirect) return redirect(out.redirect); // the flow continues elsewhere (for example GitHub's install page); the cookie stays
    const descs = Array.isArray(out) ? out : [out];
    const saved = [];
    let lastError;
    for (const d of descs) {
      try {
        saved.push(await saveConnection(ctx, state.w, provider, method, d));
      } catch (e) {
        lastError = e;
      }
    }
    if (!saved.length) throw lastError;
    // Some providers only give full history right after approval, so the first import starts now, not when someone next looks.
    if (provider.syncOnConnect) for (const row of saved) await runSync(ctx, row.id, { kind: "connect", budgetMs: 35_000 });
    return appRedirect(ctx, request, state.w, { connected: providerId }, [clear]);
  } catch (e) {
    if (!(e instanceof ConnectError)) {
      // Things people can cause (no longer an admin, a replayed link) are warnings; anything else is worth an alert.
      const expected = e instanceof HttpError && e.status < 500;
      ctx.log(expected ? "warn" : "error", "oauth callback failed", { provider: providerId, error: String(e?.message ?? e).slice(0, 200) });
    }
    return fail(reasonFor(e), state.w);
  }
}

async function manualSync(ctx, request, id) {
  ctx.requireCore();
  const user = await ctx.authenticate(request);
  const body = await readJson(request);
  await ctx.authorize(user, body.workspace_id, { roles: OWNERS });
  const out = await runSync(ctx, id, { kind: "manual", force: true, workspaceId: body.workspace_id });
  return json(out);
}

async function refresh(ctx, request) {
  ctx.requireCore();
  const user = await ctx.authenticate(request);
  const body = await readJson(request);
  await ctx.authorize(user, body.workspace_id, { allowDemo: true });
  const results = await refreshWorkspace(ctx, body.workspace_id);
  return json({
    results: results.map((r) => ({
      id: r.id, provider: r.provider, ran: !!r.ran, done: r.done, ok: r.ok, skipped: r.skipped, retry_in: r.retry_in,
      needs_reconnect: r.needs_reconnect, rate_limited: r.rate_limited, error: r.error,
    })),
  });
}

async function disconnect(ctx, request, id) {
  ctx.requireCore();
  const user = await ctx.authenticate(request);
  const body = await readJson(request);
  await ctx.authorize(user, body.workspace_id, { roles: OWNERS });
  const row = await ctx.db.rpc("svc_get_integration", { p_integration: id });
  if (!row?.integration || row.integration.workspace_id !== body.workspace_id) throw new HttpError(404, "not_found", "That connection doesn't exist.");
  // Tell the provider to cut BLOOM off where it can (best effort: the credentials are deleted either way).
  try {
    const provider = getProvider(row.integration.provider);
    if (row.credentials && provider.revoke) await provider.revoke(ctx, { integration: row.integration, credentials: readCredentials(ctx, row.integration, row.credentials) });
  } catch (e) {
    ctx.log("info", "revoke skipped", { provider: row.integration.provider, error: String(e?.message ?? e).slice(0, 120) });
  }
  await ctx.db.rpc("svc_disconnect", { p_ws: body.workspace_id, p_id: id, p_delete_data: body.delete_data === true });
  return json({ status: "disconnected" });
}

// ---------------------------------------------------------------- the front door

/** GET/POST /api/integrations/... */
export async function handleIntegrations(ctx, request) {
  try {
    const url = new URL(request.url);
    const parts = routeParts(url.pathname);
    const method = request.method.toUpperCase();

    if (method === "GET" && parts[0] === "providers" && parts.length === 1) {
      if (ctx.config.supabaseUrl && ctx.config.anonKey) await ctx.authenticate(request); // signed-in people only (unless the server can't check yet)
      return json(catalog(ctx));
    }
    if (method === "GET" && parts[0] === "callback" && parts.length === 2) return await callback(ctx, request, url, parts[1]);
    if (method === "POST" && parts[0] === "connect" && parts.length === 2) return await connect(ctx, request, parts[1]);
    if (method === "POST" && parts[0] === "refresh" && parts.length === 1) return await refresh(ctx, request);
    if (method === "POST" && parts.length === 2 && parts[1] === "sync") return await manualSync(ctx, request, parts[0]);
    if (method === "POST" && parts.length === 2 && parts[1] === "disconnect") return await disconnect(ctx, request, parts[0]);
    throw new HttpError(404, "not_found", "Unknown integration endpoint.");
  } catch (e) {
    return errorResponse(ctx, e);
  }
}

/** POST /api/webhooks/github */
export async function handleWebhook(ctx, request, providerId) {
  try {
    if (providerId !== "github") throw new HttpError(404, "not_found", "Unknown webhook.");
    if (request.method.toUpperCase() !== "POST") throw new HttpError(405, "method_not_allowed", "Use POST.");
    ctx.requireCore();
    const secret = ctx.config.github.webhookSecret;
    if (!secret) throw new HttpError(503, "not_configured", "GITHUB_WEBHOOK_SECRET isn't set.");
    const raw = await request.text();
    if (raw.length > 5_000_000) throw new HttpError(413, "too_large", "Payload too large.");
    const given = (request.headers.get("x-hub-signature-256") ?? "").replace(/^sha256=/, "");
    if (!given || !safeEqual(hmacHex(secret, raw), given)) throw new HttpError(401, "bad_signature", "Signature mismatch.");

    const event = request.headers.get("x-github-event") ?? "";
    const delivery = request.headers.get("x-github-delivery") ?? randomBytes(8).toString("hex");
    if (event === "ping") return json({ ok: true, pong: true });
    let payload;
    try {
      payload = JSON.parse(raw);
    } catch {
      throw new HttpError(400, "bad_json", "Payload isn't JSON.");
    }
    const installation = payload.installation?.id;
    if (!installation) return json({ ok: true, ignored: "no_installation" });
    const found = await ctx.db.rpc("svc_find_integration", { p_provider: "github", p_external_id: String(installation) });
    if (!found) return json({ ok: true, ignored: "unknown_installation" });

    const row = await ctx.db.rpc("svc_get_integration", { p_integration: found.id });
    const integration = row.integration;
    const repos = new Map(((await ctx.db.rpc("svc_repositories", { p_integration: found.id })) ?? []).map((r) => [r.external_id, r.tracking_enabled]));
    const provider = getProvider("github");
    const result = await provider.applyWebhook(ctx, { event, payload, integration, sink: makeSink(ctx, integration), tracked: (id) => repos.get(id) });

    if (result.action === "disconnect") await ctx.db.rpc("svc_disconnect", { p_ws: found.workspace_id, p_id: found.id, p_delete_data: false });
    else if (result.action === "suspend") await ctx.db.rpc("svc_set_integration", { p_integration: found.id, p_patch: { status: "error", last_error: "The BLOOM GitHub App is suspended on that account." } });
    else if (result.action === "unsuspend") await ctx.db.rpc("svc_set_integration", { p_integration: found.id, p_patch: { status: "connected", last_error: "" } });
    else if (result.action === "uses_deployments" && payload.repository?.id) {
      const map = { ...(integration.settings?.deploy_repos ?? {}), [payload.repository.id]: true };
      await ctx.db.rpc("svc_set_integration", { p_integration: found.id, p_patch: { settings: { deploy_repos: map } } });
    }
    await ctx.db.rpc("svc_record_webhook", { p_provider: "github", p_event_id: delivery, p_event_type: event, p_ws: found.workspace_id });
    return json({ ok: true, handled: result.handled });
  } catch (e) {
    return errorResponse(ctx, e);
  }
}

/**
 * Google's rules for YouTube data: once someone has withdrawn BLOOM's access, what was imported has to be deleted within 30
 * days. A YouTube connection that has been failing for this many days is cleaned up by the daily job (the pages show the
 * same deadline). Keep this in step with YOUTUBE_PURGE_DAYS in the front end.
 */
export const YOUTUBE_PURGE_DAYS = 25;

/** Invitations nobody can use any more are deleted this many days after they were used, cancelled or expired. */
export const INVITE_KEEP_DAYS = 30;

/** Runs the daily clean-ups. None of them may stop the sync round, so a failure (for example migration 0007 not run yet) is only logged. */
async function cleanUp(ctx) {
  const out = { youtube: 0, invites: 0 };
  const attempt = async (what, fn) => {
    try {
      return await fn();
    } catch (e) {
      out.failed = true;
      ctx.log("error", `${what} failed`, { error: String(e?.message ?? e).slice(0, 200) });
      return null;
    }
  };
  const yt = await attempt("YouTube clean-up", () => ctx.db.rpc("svc_purge_revoked", { p_days: YOUTUBE_PURGE_DAYS }));
  out.youtube = Number(yt?.youtube_purged) || 0;
  if (out.youtube > 0) ctx.log("info", "deleted YouTube data after access stayed revoked", { connections: out.youtube });
  out.invites = Number(await attempt("invitation clean-up", () => ctx.db.rpc("svc_purge_old_invites", { p_days: INVITE_KEEP_DAYS }))) || 0;
  return out;
}

/** GET /api/cron — called by Vercel Cron (and, optionally, any outside scheduler) with `Authorization: Bearer <CRON_SECRET>`. */
export async function handleCron(ctx, request) {
  try {
    ctx.requireCore();
    const secret = ctx.config.cronSecret;
    if (!secret) throw new HttpError(503, "not_configured", "CRON_SECRET isn't set, so scheduled syncing is switched off.");
    const given = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
    if (!given || !safeEqual(given, secret)) throw new HttpError(401, "unauthorized", "Wrong or missing cron secret.");
    const purged = await cleanUp(ctx); // first, so a connection that is about to be cleaned up isn't synced again
    const results = await runDue(ctx);
    return json({ checked: results.length, purged, results: results.map((r) => ({ provider: r.provider, ran: !!r.ran, done: r.done, skipped: r.skipped, error: r.error })) });
  } catch (e) {
    return errorResponse(ctx, e);
  }
}

// ---------------------------------------------------------------- errors

export function errorResponse(ctx, e) {
  if (e instanceof HttpError) return json({ error: { code: e.code, message: e.message } }, e.status);
  if (e instanceof ConnectError) return json({ error: { code: "connect_failed", reason: e.reason, message: e.message } }, 422);
  if (e instanceof ConfigError) return json({ error: { code: "not_configured", message: e.message, missing: e.missing } }, 503);
  if (e instanceof DbError) {
    if (e.code === "OR409") return json({ error: { code: "account_in_use", message: "That account is already connected to another BLOOM workspace. Disconnect it there first." } }, 409);
    if (e.code === "PGRST202" || /could not find the function/i.test(e.message)) {
      return json({ error: { code: "migration_missing", message: "BLOOM's database needs migration 0006_integrations.sql. Run it in the Supabase SQL editor (see docs/INTEGRATIONS.md)." } }, 503);
    }
    const status = dbErrorStatus(e);
    if (status !== 500) return json({ error: { code: String(e.code), message: e.message } }, status);
  }
  if (e instanceof RateLimitError) return json({ error: { code: "rate_limited", message: publicMessage(e) } }, 429, { "retry-after": String(e.retryAfterSec) });
  if (e instanceof AuthError) return json({ error: { code: "provider_auth", message: publicMessage(e) } }, 502);
  if (e instanceof ProviderError) return json({ error: { code: "provider_error", message: publicMessage(e) } }, 502);
  ctx.log("error", "unhandled", { error: String(e?.message ?? e).slice(0, 300) });
  return json({ error: { code: "server_error", message: "Something went wrong. Try again in a moment." } }, 500);
}
