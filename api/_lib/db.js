// The server talks to Postgres only through its service-role functions (svc_* and ingest_*), over Supabase's REST API.
// Nothing here can be reached from a browser: the functions' execute rights are granted to the service role alone.

import { DbError } from "./errors.js";

/**
 * Supabase has two kinds of project key. The older ones (anon, service_role) are JWTs and are sent both as `apikey` and as
 * a bearer token. The newer ones (`sb_publishable_…`, `sb_secret_…`) are not JWTs, and Supabase wants them in `apikey` alone.
 * @param {string | undefined} key
 */
export const looksLikeJwt = (key) => /^eyJ[\w-]+\.[\w-]+\.[\w-]*$/.test(String(key ?? ""));

/** @param {string | undefined} key */
export function keyHeaders(key) {
  return looksLikeJwt(key) ? { apikey: key, authorization: `Bearer ${key}` } : { apikey: key };
}

/**
 * @param {{ supabaseUrl?: string, serviceKey?: string, anonKey?: string }} config
 * @param {typeof fetch} fetchImpl
 */
export function createDb(config, fetchImpl) {
  const base = config.supabaseUrl;

  /** Calls a database function. Throws DbError (with the SQLSTATE in `.code`) when the function raises. */
  async function rpc(fn, args = {}) {
    const res = await fetchImpl(`${base}/rest/v1/rpc/${fn}`, {
      method: "POST",
      headers: {
        ...keyHeaders(config.serviceKey),
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify(args),
    });
    const text = await res.text();
    let body = null;
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        body = { message: text.slice(0, 300) };
      }
    }
    if (!res.ok) throw new DbError(res.status, body);
    return body;
  }

  /** Who a Supabase access token belongs to (null if it is invalid or expired). */
  async function getUser(accessToken) {
    if (!accessToken) return null;
    const res = await fetchImpl(`${base}/auth/v1/user`, {
      headers: { apikey: config.anonKey, authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) return null;
    const u = await res.json().catch(() => null);
    return u?.id ? { id: u.id, email: u.email ?? null } : null;
  }

  return { rpc, getUser };
}

/** How a database error should look to the caller. */
export function dbErrorStatus(e) {
  switch (e?.code) {
    case "OR401": return 401;
    case "OR403": return 403;
    case "OR404": return 404;
    case "OR409": return 409;
    case "OR422": return 422;
    default: return 500;
  }
}
