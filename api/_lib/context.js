// Everything a request handler needs, created once per server instance and easy to replace in tests.

import { loadConfig, missingCore } from "./config.js";
import { createVault } from "./crypto.js";
import { createDb } from "./db.js";
import { ConfigError, HttpError } from "./errors.js";
import { bearerToken } from "./http.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v) => typeof v === "string" && UUID.test(v);

/**
 * @param {{ env?: Record<string,string|undefined>, fetch?: typeof fetch, now?: () => number, db?: any, vault?: any }} [opts]
 */
export function createContext({ env = process.env, fetch: fetchImpl, now = Date.now, db, vault } = {}) {
  const config = loadConfig(env);
  const f = fetchImpl ?? ((...a) => globalThis.fetch(...a));
  let _db = db;
  let _vault = vault;
  const ctx = {
    config,
    fetch: f,
    now,
    get db() {
      return (_db ??= createDb(config, f));
    },
    get vault() {
      return (_vault ??= createVault(config.encryptionKey));
    },
    /** Throws ConfigError (naming what is missing) unless the settings every connection needs are present. */
    requireCore() {
      const missing = missingCore(config);
      if (missing.length) throw new ConfigError(`The integration server isn't set up yet. Missing: ${missing.join(", ")}.`, missing);
    },
    /** Never log secrets: callers pass only ids, provider names and short messages. */
    log(level, message, extra = {}) {
      const line = JSON.stringify({ level, message, ...extra });
      if (level === "error") console.error(line);
      else console.log(line);
    },
    /** The signed-in user for a request, or a 401. */
    async authenticate(request) {
      const token = bearerToken(request);
      if (!token) throw new HttpError(401, "unauthenticated", "Sign in to continue.");
      const user = await ctx.db.getUser(token);
      if (!user) throw new HttpError(401, "unauthenticated", "Your session has expired. Sign in again.");
      return user;
    },
    /**
     * Checks the user belongs to the workspace (and has one of `roles`). Sample workspaces are read-only unless `allowDemo`.
     * @returns {Promise<{ role: string, is_demo: boolean, name: string }>}
     */
    async authorize(user, workspaceId, { roles, allowDemo = false } = {}) {
      if (!isUuid(workspaceId)) throw new HttpError(400, "bad_workspace", "Pick a workspace first.");
      const a = await ctx.db.rpc("svc_authorize", { p_user: user.id, p_ws: workspaceId });
      if (!a) throw new HttpError(403, "forbidden", "You don't have access to this workspace.");
      if (roles && !roles.includes(a.role)) throw new HttpError(403, "forbidden", "Only a workspace owner or admin can do that.");
      if (a.is_demo && !allowDemo) throw new HttpError(403, "demo_workspace", "This is a sample workspace. Create your own workspace to connect real accounts.");
      return a;
    },
  };
  return ctx;
}

let shared;
/** The instance used by the deployed functions. */
export const getContext = () => (shared ??= createContext());
