// GET /api/health: a public page that says whether BLOOM's server is set up, and what to fix if it isn't.
//
// It never includes a secret. What it does include: yes/no answers, the NAMES of settings that are missing (not their
// values), and one timestamp (when anything was last synced). A healthy answer is cached for 30 seconds, so reloading the
// page, or a monitoring service checking it every minute, doesn't add up to load on the database.

import { missingCore } from "./config.js";
import { DbError } from "./errors.js";
import { json } from "./http.js";
import { catalog } from "./integrations.js";

const NIL = "00000000-0000-0000-0000-000000000000";
const FRESH_MS = 30_000;
/** Per server context: the last healthy report and when it was made. */
const memo = new WeakMap();

/** @param {ReturnType<typeof import("./context.js").createContext>} ctx */
export async function handleHealth(ctx) {
  const hit = memo.get(ctx);
  if (hit && ctx.now() - hit.at < FRESH_MS) return respond(hit.report);
  const report = await inspect(ctx);
  if (report.status === "ok") memo.set(ctx, { at: ctx.now(), report });
  else memo.delete(ctx); // when something is wrong, every look is a fresh one, so a fix shows up straight away
  return respond(report);
}

function respond(report) {
  return json(report, report.status === "down" ? 503 : 200, {
    "cache-control": report.status === "ok" ? "public, max-age=0, s-maxage=30, stale-while-revalidate=60" : "no-store",
    "x-robots-tag": "noindex",
  });
}

const missingFunction = (e) => e instanceof DbError && (e.code === "PGRST202" || /could not find the function/i.test(e.message));

/** Asks the database for something harmless: does it answer to the service key, and does this function exist? */
async function ask(ctx, fn, args = {}) {
  try {
    return { ok: true, value: await ctx.db.rpc(fn, args) };
  } catch (e) {
    if (missingFunction(e)) return { ok: true, missing: true };
    if (e instanceof DbError && (e.status === 401 || e.status === 403)) return { ok: false, why: "rejected" };
    return { ok: false, why: "failed" };
  }
}

async function inspect(ctx) {
  const problems = [];
  const missing = missingCore(ctx.config);
  const settings = { ok: missing.length === 0, missing };
  if (!settings.ok) problems.push(`Add ${missing.join(", ")} in Vercel (Settings, then Environment Variables) for every environment, then redeploy.`);

  let database = { ok: false };
  let scripts = { integrations: null, team: null };
  let lastSync = null;
  let overdue = null;

  if (settings.ok) {
    const started = performance.now();
    const [base, extra] = await Promise.all([ask(ctx, "svc_authorize", { p_user: NIL, p_ws: NIL }), ask(ctx, "svc_health")]);
    const answered = base.ok && extra.ok;
    database = answered ? { ok: true, ms: Math.round(performance.now() - started) } : { ok: false };
    if (!answered) {
      const rejected = base.why === "rejected" || extra.why === "rejected";
      problems.push(rejected
        ? "The database refused BLOOM's key. Check SUPABASE_SERVICE_ROLE_KEY in Vercel is the service-role (secret) key from the same Supabase project as SUPABASE_URL."
        : "BLOOM couldn't reach the database. Check SUPABASE_URL in Vercel, and that the Supabase project isn't paused.");
    } else {
      scripts = { integrations: !base.missing, team: !extra.missing };
      if (base.missing) problems.push("The database is missing the integrations script. Run migrations/0006_integrations.sql in the Supabase SQL editor (and 0001 to 0005 first if you haven't).");
      if (extra.missing) problems.push("The database is missing the team and account script. Run migrations/0007_team_and_account.sql in the Supabase SQL editor to switch on invitations, Settings and the YouTube clean-up.");
      if (!extra.missing) {
        lastSync = typeof extra.value?.last_sync_at === "string" ? extra.value.last_sync_at : null;
        overdue = !!extra.value?.youtube_overdue;
      }
    }
  }

  const secretSet = !!ctx.config.cronSecret;
  if (!secretSet) problems.push("Add CRON_SECRET in Vercel (any long random string), then redeploy. Without it the daily sync, and the deletion of YouTube data after access is withdrawn, don't run.");
  if (overdue) problems.push("YouTube data for a connection that lost access is overdue for deletion. Check that the daily job, /api/cron, is running and has the right CRON_SECRET.");

  // For each service, each way of connecting it: is this server set up for that way? (Yes/no only, never which setting is missing.)
  const services = Object.fromEntries(catalog(ctx).providers.map((p) => [p.id, Object.fromEntries(p.methods.map((m) => [m.id, settings.ok && m.configured]))]));
  const down = !settings.ok || !database.ok || scripts.integrations === false;
  return {
    status: down ? "down" : problems.length ? "degraded" : "ok",
    checked_at: new Date(ctx.now()).toISOString(),
    settings,
    database,
    scripts,
    daily_job: { ok: secretSet && !overdue, secret_set: secretSet, last_sync_at: lastSync, youtube_cleanup: overdue === null ? "unknown" : overdue ? "overdue" : "current" },
    services,
    problems,
  };
}
