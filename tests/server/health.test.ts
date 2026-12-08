// @vitest-environment node
/// <reference types="node" />
// /api/health: what it says when everything is fine, and what it says (and doesn't say) when something isn't.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createContext } from "../../api/_lib/context.js";
import { handleHealth } from "../../api/_lib/health.js";
import { handleCron } from "../../api/_lib/integrations.js";
import { createWorld, req, SUPABASE, type World } from "./harness";

const SECRETS = ["service-key-for-tests", "anon-key-for-tests", "cron-secret-for-tests", Buffer.alloc(32, 7).toString("base64")];
const ENV = {
  SUPABASE_URL: SUPABASE, VITE_SUPABASE_ANON_KEY: "anon-key-for-tests", SUPABASE_SERVICE_ROLE_KEY: "service-key-for-tests",
  BLOOM_ENCRYPTION_KEY: SECRETS[3], CRON_SECRET: "cron-secret-for-tests", APP_URL: "https://bloom.test",
};

let w: World;
const worlds: World[] = [];
/** A fresh database, for the tests that break something on purpose. */
async function spare() { const x = await createWorld(); worlds.push(x); return x; }
/** A context for the health page whose database calls are counted. */
function counted(world: World, env: Record<string, string> = {}) {
  const seen: string[] = [];
  const ctx = createContext({
    env: { ...ENV, ...env },
    fetch: (async (input: any, init: any) => { const u = String(typeof input === "string" ? input : input.url); if (u.startsWith(SUPABASE)) seen.push(new URL(u).pathname); return world.fetch(input, init); }) as any,
    now: () => world.state.now,
  });
  return { ctx, seen };
}
const get = async (ctx: any) => {
  const r = await handleHealth(ctx);
  const text = await r.text();
  return { r, text, body: JSON.parse(text) as any };
};

beforeAll(async () => { w = await createWorld(); }, 60_000);
afterAll(async () => { await w.db.close(); for (const x of worlds) await x.db.close(); });

describe("a healthy server", () => {
  it("says so, with what it checked", async () => {
    const { r, body } = await get(w.makeCtx());
    expect(r.status).toBe(200);
    expect(body).toEqual({
      status: "ok",
      checked_at: new Date(w.state.now).toISOString(),
      settings: { ok: true, missing: [] },
      database: { ok: true, ms: expect.any(Number) },
      scripts: { integrations: true, team: true },
      daily_job: { ok: true, secret_set: true, last_sync_at: null, youtube_cleanup: "current" },
      services: {
        stripe: { key: true },
        shopify: { oauth: false, app: true, token: true },
        github: { app: false, token: true },
        youtube: { oauth: false },
        barclays: { openbanking: false },
      },
      problems: [],
    });
  });

  it("is open to anyone, but never shows a secret", async () => {
    const { r, text } = await get(w.makeCtx({ GITHUB_CLIENT_SECRET: "gh-secret-value", GOOGLE_CLIENT_SECRET: "google-secret-value", SHOPIFY_CLIENT_SECRET: "shop-secret-value" }));
    expect(r.status).toBe(200);
    for (const secret of [...SECRETS, "gh-secret-value", "google-secret-value", "shop-secret-value"]) expect(text).not.toContain(secret);
  });

  it("shows which ways of connecting this server is set up for", async () => {
    const { body } = await get(w.makeCtx({ GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "secret", SHOPIFY_CLIENT_ID: "id", SHOPIFY_CLIENT_SECRET: "secret" }));
    expect(body.services.youtube).toEqual({ oauth: true });
    expect(body.services.shopify).toEqual({ oauth: true, app: true, token: true });
    expect(body.services.github.app).toBe(false);
    expect(body.status).toBe("ok"); // the optional ones being off isn't a problem
  });

  it("may be cached for half a minute, and is marked not to be indexed", async () => {
    const { r } = await get(w.makeCtx());
    expect(r.headers.get("cache-control")).toContain("s-maxage=30");
    expect(r.headers.get("x-robots-tag")).toBe("noindex");
    expect(r.headers.get("content-type")).toContain("application/json");
  });

  it("asks the database once, then answers from memory until half a minute has passed", async () => {
    const { ctx, seen } = counted(w);
    await get(ctx);
    const first = seen.length;
    expect(first).toBeGreaterThan(0);
    await get(ctx);
    expect(seen.length).toBe(first);
    w.state.now += 29_000;
    await get(ctx);
    expect(seen.length).toBe(first);
    w.state.now += 2_000;
    await get(ctx);
    expect(seen.length).toBe(first * 2);
  });
});

describe("when something is missing", () => {
  it("lists the settings that are missing by name, and doesn't touch the database", async () => {
    const { ctx, seen } = counted(w, { SUPABASE_SERVICE_ROLE_KEY: "", BLOOM_ENCRYPTION_KEY: "" });
    const { r, body, text } = await get(ctx);
    expect(r.status).toBe(503);
    expect(body.status).toBe("down");
    expect(body.settings).toEqual({ ok: false, missing: ["SUPABASE_SERVICE_ROLE_KEY", "BLOOM_ENCRYPTION_KEY"] });
    expect(body.database).toEqual({ ok: false });
    expect(body.scripts).toEqual({ integrations: null, team: null });
    expect(body.problems[0]).toContain("SUPABASE_SERVICE_ROLE_KEY, BLOOM_ENCRYPTION_KEY");
    expect(body.services.stripe).toEqual({ key: false });
    expect(seen).toEqual([]);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(text).not.toContain("service-key-for-tests");
  });

  it("says when the database can't be reached", async () => {
    const ctx = createContext({ env: ENV, fetch: (async () => { throw new TypeError("fetch failed"); }) as any, now: () => w.state.now });
    const { r, body } = await get(ctx);
    expect(r.status).toBe(503);
    expect(body.status).toBe("down");
    expect(body.database).toEqual({ ok: false });
    expect(body.problems.join(" ")).toMatch(/couldn't reach the database/i);
  });

  it("says when the database refuses the key, without repeating the key", async () => {
    const { r, body, text } = await get(w.makeCtx({ SUPABASE_SERVICE_ROLE_KEY: "the-wrong-key-123" }));
    expect(r.status).toBe(503);
    expect(body.database.ok).toBe(false);
    expect(body.problems.join(" ")).toMatch(/refused BLOOM's key/i);
    expect(text).not.toContain("the-wrong-key-123");
  });

  it("is only 'degraded' (still 200) without CRON_SECRET, and says what that switches off", async () => {
    const { r, body } = await get(w.makeCtx({ CRON_SECRET: "" }));
    expect(r.status).toBe(200);
    expect(body.status).toBe("degraded");
    expect(body.daily_job).toMatchObject({ ok: false, secret_set: false });
    expect(body.problems.join(" ")).toContain("CRON_SECRET");
    expect(r.headers.get("cache-control")).toBe("no-store");
  });

  it("doesn't remember a problem: the very next look is a fresh one", async () => {
    const { ctx, seen } = counted(w, { CRON_SECRET: "" });
    await get(ctx);
    const first = seen.length;
    await get(ctx);
    expect(seen.length).toBe(first * 2);
  });

  it("is 'degraded' when the team script (0007) hasn't been run, and says which one to run", async () => {
    const x = await spare();
    await x.sql("drop function public.svc_health()");
    const { r, body } = await get(x.makeCtx());
    expect(r.status).toBe(200);
    expect(body.status).toBe("degraded");
    expect(body.scripts).toEqual({ integrations: true, team: false });
    expect(body.problems.join(" ")).toContain("migrations/0007_team_and_account.sql");
    expect(body.daily_job.youtube_cleanup).toBe("unknown");
  }, 60_000);

  it("is 'down' when the integrations script (0006) hasn't been run, and says which one to run", async () => {
    const x = await spare();
    await x.sql("drop function public.svc_authorize(uuid, uuid)");
    const { r, body } = await get(x.makeCtx());
    expect(r.status).toBe(503);
    expect(body.status).toBe("down");
    expect(body.scripts.integrations).toBe(false);
    expect(body.problems.join(" ")).toContain("migrations/0006_integrations.sql");
  }, 60_000);
});

describe("the daily job", () => {
  it("shows when anything last synced, and notices YouTube clean-up that is overdue until it is done", async () => {
    const x = await spare();
    const owner = await x.user("owner@acme.test");
    const make = async (provider: string, status: string) => {
      const ws = await x.workspace(`${provider}-${status}`, owner.id);
      const [i] = await x.sql("insert into connected_integrations(workspace_id, provider, status, external_account_id) values ($1, $2, $3, $4) returning id", [ws, provider, status, `ext-${ws}`]);
      return i.id as string;
    };
    const stripe = await make("stripe", "connected");
    await x.sql("update connected_integrations set last_synced_at = '2026-12-03T10:00:00Z' where id = $1", [stripe]);
    const lost = await make("youtube", "error");
    await x.sql("update connected_integrations set error_since = now() - interval '40 days' where id = $1", [lost]);

    const before = (await get(x.makeCtx())).body;
    expect(Date.parse(before.daily_job.last_sync_at)).toBe(Date.parse("2026-12-03T10:00:00Z"));
    expect(before.daily_job).toMatchObject({ ok: false, youtube_cleanup: "overdue" });
    expect(before.status).toBe("degraded");
    expect(before.problems.join(" ")).toMatch(/overdue for deletion/);

    await x.sql("select public.svc_purge_revoked(25)");
    const after = (await get(x.makeCtx())).body;
    expect(after.daily_job).toMatchObject({ ok: true, youtube_cleanup: "current" });
    expect(after.status).toBe("ok");
  }, 60_000);

  it("isn't alarmed by a connection that failed recently", async () => {
    const x = await spare();
    const owner = await x.user("owner@acme.test");
    const ws = await x.workspace("Acme", owner.id);
    const [i] = await x.sql("insert into connected_integrations(workspace_id, provider, status, external_account_id) values ($1, 'youtube', 'error', 'ext-1') returning id", [ws]);
    await x.sql("update connected_integrations set error_since = now() - interval '27 days' where id = $1", [i.id]);
    expect((await get(x.makeCtx())).body.daily_job.youtube_cleanup).toBe("current"); // past the 25-day clean-up but inside the 28-day margin: the next daily run will do it
  }, 60_000);
});

describe("the scheduled job also cleans up YouTube data", () => {
  const auth = { headers: { authorization: "Bearer cron-secret-for-tests" } };
  const seed = async (x: World, days: number) => {
    const owner = await x.user(`o${Math.random().toString(36).slice(2, 7)}@acme.test`);
    const ws = await x.workspace(`Acme ${days}`, owner.id);
    const [i] = await x.sql("insert into connected_integrations(workspace_id, provider, status, external_account_id, last_error) values ($1, 'youtube', 'error', $2, 'revoked') returning id", [ws, `ext-${ws}`]);
    await x.sql("update connected_integrations set error_since = now() - make_interval(days => $2) where id = $1", [i.id, days]); // a new failure always starts its clock now, so wind it back
    await x.sql("insert into channels(workspace_id, integration_id, external_id, title) values ($1, $2, 'UC1', 'My channel')", [ws, i.id]);
    return { ws, id: i.id as string };
  };
  const channels = async (x: World, ws: string) => (await x.sql("select count(*)::int n from channels where workspace_id = $1", [ws]))[0].n as number;
  const status = async (x: World, id: string) => (await x.sql("select status from connected_integrations where id = $1", [id]))[0].status as string;

  it("deletes data for access that stayed revoked past 25 days, and keeps the rest", async () => {
    const x = await spare();
    const old = await seed(x, 26), recent = await seed(x, 10);
    const r = await handleCron(x.makeCtx(), req("/api/cron", auth));
    expect(r.status).toBe(200);
    expect((await r.json()).purged).toEqual({ youtube: 1, invites: 0 });
    expect(await status(x, old.id)).toBe("disconnected");
    expect(await channels(x, old.ws)).toBe(0);
    expect(await status(x, recent.id)).toBe("error");
    expect(await channels(x, recent.ws)).toBe(1);
    expect((await (await handleCron(x.makeCtx(), req("/api/cron", auth))).json()).purged).toEqual({ youtube: 0, invites: 0 }); // nothing left to do
  }, 60_000);

  it("also deletes invitations nobody can use any more", async () => {
    const x = await spare();
    const owner = await x.user("owner@acme.test");
    const ws = await x.workspace("Acme", owner.id);
    await x.sql("insert into workspace_invites(workspace_id, email, role, token_hash, expires_at) values ($1, 'old@x.test', 'member', 'h1', now() - interval '60 days'), ($1, 'new@x.test', 'member', 'h2', now() + interval '3 days')", [ws]);
    const body = await (await handleCron(x.makeCtx(), req("/api/cron", auth))).json();
    expect(body.purged).toEqual({ youtube: 0, invites: 1 });
    expect((await x.sql("select email from workspace_invites")).map((r) => r.email)).toEqual(["new@x.test"]);
  }, 60_000);

  it("does one clean-up even when the other can't run", async () => {
    const x = await spare();
    const old = await seed(x, 30);
    await x.sql("drop function public.svc_purge_old_invites(integer)");
    const body = await (await handleCron(x.makeCtx(), req("/api/cron", auth))).json();
    expect(body.purged).toEqual({ youtube: 1, invites: 0, failed: true });
    expect(await channels(x, old.ws)).toBe(0);
  }, 60_000);

  it("is not run for anyone without the secret", async () => {
    const x = await spare();
    const old = await seed(x, 30);
    expect((await handleCron(x.makeCtx(), req("/api/cron"))).status).toBe(401);
    expect((await handleCron(x.makeCtx(), req("/api/cron", { headers: { authorization: "Bearer nope" } }))).status).toBe(401);
    expect(await channels(x, old.ws)).toBe(1);
  }, 60_000);

  it("still syncs when the clean-up can't run (the 0007 script isn't in yet), and says it failed", async () => {
    const x = await spare();
    await x.sql("drop function public.svc_purge_revoked(integer)");
    const r = await handleCron(x.makeCtx(), req("/api/cron", auth));
    expect(r.status).toBe(200);
    const body = await r.json();
    expect(body.purged).toEqual({ youtube: 0, invites: 0, failed: true });
    expect(body.checked).toBe(0);
  }, 60_000);
});
