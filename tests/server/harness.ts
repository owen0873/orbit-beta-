/// <reference types="node" />
// A real Postgres (PGlite) with Bloom's migrations applied, behind a fake Supabase REST API, plus a fake internet.
// Lets the server code run end to end — real database functions, real encryption — with only the providers made up.

import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import fs from "node:fs";
import path from "node:path";
import { createContext } from "../../api/_lib/context.js";

export const SUPABASE = "https://db.test";
const MIGRATIONS = ["0001_orbit_core.sql", "0002_tracking_and_sync.sql", "0003_stripe_account_uniqueness.sql", "0004_customer_rollup_v2.sql", "0005_direct_api.sql", "0006_integrations.sql", "0007_team_and_account.sql"];

const BOOT = `
create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
create schema auth;
create table auth.users (id uuid primary key default gen_random_uuid(), email text);
create function auth.uid() returns uuid language sql stable as $f$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $f$;
grant usage on schema auth to anon, authenticated, service_role;
grant execute on function auth.uid() to anon, authenticated, service_role;
grant usage on schema public to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
`;

export type MockRequest = { url: URL; method: string; headers: Headers; body: string; json: any };
export type MockReply = Response | Record<string, unknown> | unknown[] | { __status: number; body?: unknown; headers?: Record<string, string> };
export type MockHandler = (req: MockRequest) => MockReply | Promise<MockReply>;

export const reply = (status: number, body?: unknown, headers: Record<string, string> = {}) => ({ __status: status, body, headers });

export async function bootDb() {
  const db = new PGlite({ extensions: { pgcrypto } });
  await db.exec(BOOT);
  for (const f of MIGRATIONS) await db.exec(fs.readFileSync(path.resolve("migrations", f), "utf8"));
  return db;
}

/** Calls a public function the way PostgREST does: JSON arguments by name, as the service role. */
async function callRpc(db: PGlite, fn: string, args: Record<string, any>) {
  const sig: any[] = (
    await db.query(
      `select p.proargnames as names, p.prorettype::regtype::text as ret,
              (select array_agg(format_type(t, null) order by ord) from unnest(string_to_array(p.proargtypes::text, ' ')::oid[]) with ordinality as u(t, ord)) as types
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = $1`,
      [fn],
    )
  ).rows;
  if (!sig.length) return { status: 404, body: { code: "PGRST202", message: `Could not find the function public.${fn}` } };
  const { names, types, ret } = sig[0];
  const parts: string[] = [];
  (names ?? []).forEach((name: string, i: number) => { // a function with no arguments has no names at all
    if (!(name in args)) return;
    const t = types[i];
    const v = `a->'${name}'`;
    const expr =
      t === "jsonb" ? `case when jsonb_typeof(${v}) = 'null' then null else ${v} end`
      : t.endsWith("[]") ? `(select array_agg(x) from jsonb_array_elements_text(${v}) x)::${t}`
      : `(a->>'${name}')::${t}`;
    parts.push(`${name} => ${expr}`);
  });
  const call = `public.${fn}(${parts.join(", ")})`;
  const select = ret === "void" ? `${call}::text` : `to_jsonb(${call})`;
  await db.exec("reset role; set role service_role");
  try {
    const r: any = await db.query(`with t as (select $1::jsonb as a) select ${select} as r from t`, [JSON.stringify(args)]);
    return { status: ret === "void" ? 204 : 200, body: ret === "void" ? undefined : r.rows[0]?.r ?? null };
  } catch (e: any) {
    return { status: e.code === "42501" ? 403 : 400, body: { code: e.code, message: e.message } };
  } finally {
    await db.exec("reset role");
  }
}

export async function createWorld() {
  const db = await bootDb();
  const unmocked: string[] = [];
  const calls: { method: string; url: string; body: string }[] = [];
  const handlers: { method: string; match: RegExp; fn: MockHandler }[] = [];
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = queue.then(fn, fn);
    queue = next.catch(() => undefined);
    return next;
  };

  const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    new Response(body === undefined || status === 204 ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

  const fetchImpl = async (input: any, init: any = {}): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input.url);
    const method = String(init.method ?? "GET").toUpperCase();
    const bodyText = typeof init.body === "string" ? init.body : init.body ? String(init.body) : "";
    const headers = new Headers(init.headers ?? {});
    if (url.origin === SUPABASE) {
      const rpc = /^\/rest\/v1\/rpc\/(\w+)$/.exec(url.pathname);
      if (rpc) {
        if (headers.get("apikey") !== "service-key-for-tests") return json(401, { message: "bad key" });
        const r = await serial(() => callRpc(db, rpc[1], bodyText ? JSON.parse(bodyText) : {}));
        return json(r.status, r.body);
      }
      if (url.pathname === "/auth/v1/user") {
        const m = /^Bearer user:([0-9a-f-]{36})$/.exec(headers.get("authorization") ?? "");
        if (!m) return json(401, { message: "invalid token" });
        const rows = (await serial(() => db.query("select id, email from auth.users where id = $1", [m[1]]))).rows as any[];
        return rows[0] ? json(200, rows[0]) : json(401, { message: "unknown user" });
      }
      return json(404, { message: "no such supabase route" });
    }
    calls.push({ method, url: url.toString(), body: bodyText });
    const h = handlers.find((x) => x.method === method && x.match.test(url.toString()));
    if (!h) {
      unmocked.push(`${method} ${url}`);
      return json(599, { message: `unmocked request: ${method} ${url}` });
    }
    let parsed: any = null;
    if (bodyText) {
      try { parsed = JSON.parse(bodyText); } catch { parsed = Object.fromEntries(new URLSearchParams(bodyText)); }
    }
    const out: any = await h.fn({ url, method, headers, body: bodyText, json: parsed });
    if (out instanceof Response) return out;
    if (out && typeof out === "object" && "__status" in out) return json(out.__status, out.body, out.headers);
    return json(200, out);
  };

  const state = { now: Date.parse("2026-12-04T12:00:00Z") };
  const baseEnv: Record<string, string> = {
    SUPABASE_URL: SUPABASE,
    VITE_SUPABASE_ANON_KEY: "anon-key-for-tests",
    SUPABASE_SERVICE_ROLE_KEY: "service-key-for-tests",
    BLOOM_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
    CRON_SECRET: "cron-secret-for-tests",
    APP_URL: "https://bloom.test",
  };
  const makeCtx = (env: Record<string, string> = {}) => createContext({ env: { ...baseEnv, ...env }, fetch: fetchImpl as any, now: () => state.now });

  return {
    db,
    state,
    unmocked,
    calls,
    makeCtx,
    fetch: fetchImpl,
    /** Pretend a provider's API: on("GET", /api\.stripe\.com\/v1\/customers/, () => ({ data: [] })) */
    on(method: string, match: RegExp, fn: MockHandler) {
      handlers.unshift({ method: method.toUpperCase(), match, fn });
    },
    clearMocks() {
      handlers.length = 0;
      unmocked.length = 0;
      calls.length = 0;
    },
    /** Plain SQL as the database owner. */
    sql: async (q: string, params: unknown[] = []) => (await serial(() => db.query(q, params))).rows as any[],
    /** Create a user and return a bearer header for them. */
    async user(email: string) {
      const rows = (await serial(() => db.query("insert into auth.users(email) values ($1) returning id", [email]))).rows as any[];
      return { id: rows[0].id as string, email, headers: { authorization: `Bearer user:${rows[0].id}` } };
    },
    async workspace(name: string, ownerId: string, members: { id: string; role: string }[] = []) {
      const rows = (await serial(() => db.query("insert into workspaces(name, owner_id) values ($1, $2) returning id", [name, ownerId]))).rows as any[];
      for (const m of members) await serial(() => db.query("insert into workspace_members(workspace_id, user_id, role) values ($1,$2,$3)", [rows[0].id, m.id, m.role]));
      return rows[0].id as string;
    },
    /** Run something as a signed-in browser user would (row-level security applies). */
    async asUser<T>(userId: string, fn: (q: (sql: string, params?: unknown[]) => Promise<any[]>) => Promise<T>) {
      return serial(async () => {
        await db.exec(`reset role; select set_config('request.jwt.claim.sub', '${userId}', false); set role authenticated`);
        try {
          return await fn(async (sql, params = []) => (await db.query(sql, params as any[])).rows as any[]);
        } finally {
          await db.exec("reset role");
        }
      });
    },
  };
}

export type World = Awaited<ReturnType<typeof createWorld>>;

/** A Request like the browser or a provider would send. */
export function req(url: string, init: { method?: string; headers?: Record<string, string>; body?: unknown; raw?: string } = {}) {
  const headers = new Headers(init.headers ?? {});
  let body: string | undefined = init.raw;
  if (init.body !== undefined) {
    body = JSON.stringify(init.body);
    headers.set("content-type", "application/json");
  }
  return new Request(url.startsWith("http") ? url : `https://bloom.test${url}`, { method: init.method ?? (body !== undefined ? "POST" : "GET"), headers, body });
}
