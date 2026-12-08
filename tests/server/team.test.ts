// @vitest-environment node
/// <reference types="node" />
// Teams, invitations and account management (migration 0007), exercised as signed-in browser users against a real Postgres.
import { beforeAll, describe, expect, it } from "vitest";
import { createWorld, type World } from "./harness";

let w: World;
let owner: any, admin: any, member: any, viewer: any, newcomer: any, stranger: any;
let ws: string;

type Outcome = { ok: true; value: any } | { ok: false; code: string; message: string };

/** Calls a database function the way the browser does, as `user`, and says whether it worked. */
async function rpc(user: { id: string }, fn: string, ...args: unknown[]): Promise<Outcome> {
  const marks = args.map((_, i) => `$${i + 1}`).join(", ");
  try {
    const rows = await w.asUser(user.id, (q) => q(`select public.${fn}(${marks}) as r`, args));
    return { ok: true, value: rows[0]?.r ?? null };
  } catch (e: any) {
    return { ok: false, code: String(e.code), message: String(e.message) };
  }
}
const ok = async (user: { id: string }, fn: string, ...args: unknown[]) => {
  const r = await rpc(user, fn, ...args);
  if (!r.ok) throw new Error(`${fn} failed: ${r.code} ${r.message}`);
  return r.value;
};
const denied = async (user: { id: string }, fn: string, code: string, ...args: unknown[]) => {
  const r = await rpc(user, fn, ...args);
  expect(r.ok, `${fn} should have been refused`).toBe(false);
  if (!r.ok) expect(r.code).toBe(code);
  return r;
};
const roleOf = async (userId: string, workspace = ws) => (await w.sql("select role from workspace_members where workspace_id = $1 and user_id = $2", [workspace, userId]))[0]?.role ?? null;

beforeAll(async () => {
  w = await createWorld();
  owner = await w.user("owner@acme.test");
  admin = await w.user("admin@acme.test");
  member = await w.user("member@acme.test");
  viewer = await w.user("viewer@acme.test");
  newcomer = await w.user("Newcomer@Acme.test"); // signed up with capitals
  stranger = await w.user("stranger@else.test");
  ws = await w.workspace("Acme", owner.id, [{ id: admin.id, role: "admin" }, { id: member.id, role: "member" }, { id: viewer.id, role: "viewer" }]);
});

describe("browsers can no longer write to the tenancy tables directly", () => {
  it("refuses direct changes to workspaces and memberships, even from an owner", async () => {
    const attempts = [
      ["update workspaces set name = 'Hijacked' where id = $1", [ws]],
      ["update workspaces set owner_id = $2 where id = $1", [ws, admin.id]],
      ["delete from workspaces where id = $1", [ws]],
      ["update workspace_members set role = 'owner' where workspace_id = $1 and user_id = $2", [ws, admin.id]],
      ["insert into workspace_members(workspace_id, user_id, role) values ($1, $2, 'admin')", [ws, stranger.id]],
      ["delete from workspace_members where workspace_id = $1 and user_id = $2", [ws, member.id]],
      ["insert into workspaces(name, owner_id) values ('Mine', $1)", [owner.id]],
    ] as const;
    for (const user of [owner, admin]) {
      for (const [sql, params] of attempts) {
        await expect(w.asUser(user.id, (q) => q(sql, [...params]))).rejects.toMatchObject({ code: "42501" });
      }
    }
    expect((await w.sql("select name, owner_id from workspaces where id = $1", [ws]))[0]).toEqual({ name: "Acme", owner_id: owner.id });
  });

  it("still lets people read their own workspace and team, and nobody else's", async () => {
    expect((await w.asUser(member.id, (q) => q("select count(*)::int as n from workspace_members where workspace_id = $1", [ws])))[0].n).toBe(4);
    expect((await w.asUser(stranger.id, (q) => q("select count(*)::int as n from workspace_members where workspace_id = $1", [ws])))[0].n).toBe(0);
    expect((await w.asUser(stranger.id, (q) => q("select count(*)::int as n from workspaces")))[0].n).toBe(0);
  });

  it("can't read invitations directly at all", async () => {
    await expect(w.asUser(owner.id, (q) => q("select * from workspace_invites"))).rejects.toMatchObject({ code: "42501" });
  });
});

describe("the team list", () => {
  it("shows every member to every member, owner first, and marks who is you", async () => {
    const list = await ok(viewer, "api_list_members", ws);
    expect(list.map((m: any) => [m.email, m.role, m.is_you])).toEqual([
      ["owner@acme.test", "owner", false], ["admin@acme.test", "admin", false], ["member@acme.test", "member", false], ["viewer@acme.test", "viewer", true],
    ]);
  });
  it("is hidden from people outside the workspace", async () => {
    await denied(stranger, "api_list_members", "OR404", ws);
  });
});

describe("invitations", () => {
  let token: string;

  it("lets an owner make a link: the token is shown once and only its hash is stored", async () => {
    const made = await ok(owner, "api_create_invite", ws, "  Newcomer@Acme.test ", "member");
    expect(made).toMatchObject({ email: "newcomer@acme.test", role: "member" });
    expect(made.token).toMatch(/^[0-9a-f]{64}$/);
    token = made.token;
    const stored = await w.sql("select token_hash, email from workspace_invites where id = $1", [made.id]);
    expect(stored[0].token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(stored[0].token_hash).not.toBe(token);
    expect(JSON.stringify(await w.sql("select * from workspace_invites"))).not.toContain(token);
  });

  it("lists open invitations for owners and admins without the token, and hides them from others", async () => {
    const list = await ok(admin, "api_list_invites", ws);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ email: "newcomer@acme.test", role: "member", expired: false });
    expect(JSON.stringify(list)).not.toContain(token);
    await denied(member, "api_list_invites", "OR403", ws);
    await denied(viewer, "api_list_invites", "OR403", ws);
    await denied(stranger, "api_list_invites", "OR404", ws);
  });

  it("shows the invited person what it is for, with their address masked, and warns someone else it isn't theirs", async () => {
    const mine = await ok(newcomer, "api_invite_preview", token);
    expect(mine).toEqual({ workspace_name: "Acme", role: "member", invited_by: "owner@acme.test", invited_email: "n***@acme.test", matches_you: true, already_member: false });
    const other = await ok(stranger, "api_invite_preview", token);
    expect(other.matches_you).toBe(false);
    await denied(stranger, "api_invite_preview", "OR404", "not-a-real-token");
  });

  it("won't let someone else use it, even with the link", async () => {
    const r = await denied(stranger, "api_accept_invite", "OR403", token);
    expect(r.ok === false && r.message).toMatch(/different email address/);
    expect(await roleOf(stranger.id)).toBeNull();
  });

  it("adds the invited person with the invited role, once", async () => {
    const joined = await ok(newcomer, "api_accept_invite", token);
    expect(joined).toMatchObject({ id: ws, name: "Acme", role: "member" });
    expect(await roleOf(newcomer.id)).toBe("member");
    const again = await denied(newcomer, "api_accept_invite", "OR404", token);
    expect(again.ok === false && again.message).toMatch(/isn't valid any more/);
    expect(await ok(owner, "api_list_invites", ws)).toHaveLength(0);
  });

  it("says so when the person is already in", async () => {
    await denied(owner, "api_create_invite", "OR409", ws, "member@acme.test", "viewer");
    await denied(owner, "api_create_invite", "OR409", ws, "NEWCOMER@acme.test", "viewer");
  });

  it("replaces an open link when a new one is made for the same address", async () => {
    const first = await ok(owner, "api_create_invite", ws, "second@acme.test", "viewer");
    const second = await ok(owner, "api_create_invite", ws, "second@acme.test", "member");
    expect(second.token).not.toBe(first.token);
    const open = await ok(owner, "api_list_invites", ws);
    expect(open).toHaveLength(1);
    expect(open[0].role).toBe("member");
    const user = await w.user("second@acme.test");
    await denied(user, "api_accept_invite", "OR404", first.token);
    expect((await ok(user, "api_accept_invite", second.token)).role).toBe("member");
  });

  it("checks addresses and roles", async () => {
    for (const bad of ["", "nope", "a@b", "a b@c.d", "a@@c.d"]) await denied(owner, "api_create_invite", "OR422", ws, bad, "member");
    await denied(owner, "api_create_invite", "OR422", ws, "ok@acme.test", "owner");
    await denied(owner, "api_create_invite", "OR422", ws, "ok@acme.test", "boss");
    await denied(owner, "api_create_invite", "OR422", ws, "ok@acme.test", null);
  });

  it("stops accepting a link once it has expired or been cancelled", async () => {
    const old = await ok(owner, "api_create_invite", ws, "late@acme.test", "viewer");
    await w.sql("update workspace_invites set expires_at = now() - interval '1 minute' where id = $1", [old.id]);
    const late = await w.user("late@acme.test");
    await denied(late, "api_accept_invite", "OR404", old.token);
    const listed = await ok(owner, "api_list_invites", ws);
    expect(listed.find((i: any) => i.email === "late@acme.test")).toMatchObject({ expired: true });

    const fresh = await ok(owner, "api_create_invite", ws, "late@acme.test", "viewer");
    await ok(owner, "api_revoke_invite", ws, fresh.id);
    await denied(late, "api_accept_invite", "OR404", fresh.token);
    await denied(owner, "api_revoke_invite", "OR404", ws, fresh.id); // already gone
  });

  it("never lowers the role of someone who is already in", async () => {
    // an admin invited to the same address as their own account: the invitation is accepted but the role stays admin
    const inv = await ok(owner, "api_create_invite", ws, "someone@acme.test", "viewer");
    const someone = await w.user("someone@acme.test");
    await w.sql("insert into workspace_members(workspace_id, user_id, role) values ($1, $2, 'admin')", [ws, someone.id]);
    expect((await ok(someone, "api_accept_invite", inv.token)).role).toBe("admin");
    expect(await roleOf(someone.id)).toBe("admin");
    await w.sql("delete from workspace_members where workspace_id = $1 and user_id = $2", [ws, someone.id]);
  });
});

describe("who may invite whom", () => {
  it("lets admins invite members and viewers, but not admins", async () => {
    await ok(admin, "api_create_invite", ws, "m1@acme.test", "member");
    await ok(admin, "api_create_invite", ws, "v1@acme.test", "viewer");
    await denied(admin, "api_create_invite", "OR403", ws, "a1@acme.test", "admin");
    await ok(owner, "api_create_invite", ws, "a1@acme.test", "admin");
  });
  it("keeps members, viewers and outsiders out", async () => {
    await denied(member, "api_create_invite", "OR403", ws, "x@acme.test", "viewer");
    await denied(viewer, "api_create_invite", "OR403", ws, "x@acme.test", "viewer");
    await denied(stranger, "api_create_invite", "OR404", ws, "x@acme.test", "viewer");
  });
  it("won't let an admin cancel or overwrite an admin invitation the owner made", async () => {
    const open = (await ok(owner, "api_list_invites", ws)).find((i: any) => i.email === "a1@acme.test");
    await denied(admin, "api_revoke_invite", "OR404", ws, open.id);
    await denied(admin, "api_create_invite", "OR403", ws, "a1@acme.test", "member");
    await ok(owner, "api_revoke_invite", ws, open.id);
  });
  it("won't make invitations in a demo workspace, which is only ever yours", async () => {
    const demo = await ok(owner, "api_create_demo_workspace");
    await denied(owner, "api_create_invite", "OR409", demo.id, "x@acme.test", "viewer");
  });
  it("caps a workspace at 50 people, counting open invitations", async () => {
    const big = await w.workspace("Big", owner.id);
    for (let i = 0; i < 49; i++) await ok(owner, "api_create_invite", big, `p${i}@big.test`, "viewer");
    await denied(owner, "api_create_invite", "OR409", big, "one-too-many@big.test", "viewer");
    await ok(owner, "api_create_invite", big, "p0@big.test", "member"); // re-issuing an address that already has one is fine
  });
});

describe("changing roles and removing people", () => {
  it("lets the owner set anyone but themselves to admin, member or viewer", async () => {
    await ok(owner, "api_set_member_role", ws, viewer.id, "member");
    expect(await roleOf(viewer.id)).toBe("member");
    await ok(owner, "api_set_member_role", ws, viewer.id, "viewer");
    await ok(owner, "api_set_member_role", ws, admin.id, "member");
    await ok(owner, "api_set_member_role", ws, admin.id, "admin");
    await denied(owner, "api_set_member_role", "OR403", ws, owner.id, "admin");
    await denied(owner, "api_set_member_role", "OR422", ws, member.id, "owner");
    await denied(owner, "api_set_member_role", "OR422", ws, member.id, "root");
    await denied(owner, "api_set_member_role", "OR404", ws, stranger.id, "member");
  });
  it("lets admins switch members and viewers, but never touch admins or the owner or promote anyone to admin", async () => {
    await ok(admin, "api_set_member_role", ws, viewer.id, "member");
    await ok(admin, "api_set_member_role", ws, viewer.id, "viewer");
    await denied(admin, "api_set_member_role", "OR403", ws, member.id, "admin");
    await denied(admin, "api_set_member_role", "OR403", ws, owner.id, "member");
    await denied(admin, "api_set_member_role", "OR403", ws, admin.id, "member");
  });
  it("keeps everyone else from changing roles", async () => {
    await denied(member, "api_set_member_role", "OR403", ws, viewer.id, "member");
    await denied(viewer, "api_set_member_role", "OR403", ws, viewer.id, "admin");
    await denied(stranger, "api_set_member_role", "OR404", ws, viewer.id, "admin");
  });
  it("only ever leaves one owner", async () => {
    expect((await w.sql("select count(*)::int as n from workspace_members where workspace_id = $1 and role = 'owner'", [ws]))[0].n).toBe(1);
    await expect(w.sql("update workspace_members set role = 'owner' where workspace_id = $1 and user_id = $2", [ws, admin.id])).rejects.toMatchObject({ code: "23505" });
  });

  it("removes people: owners anyone but themselves, admins only members and viewers", async () => {
    const temp = await w.user("temp@acme.test");
    await w.sql("insert into workspace_members(workspace_id, user_id, role) values ($1, $2, 'member')", [ws, temp.id]);
    await denied(member, "api_remove_member", "OR403", ws, temp.id);
    await ok(admin, "api_remove_member", ws, temp.id);
    expect(await roleOf(temp.id)).toBeNull();
    await denied(admin, "api_remove_member", "OR404", ws, temp.id);
    await denied(admin, "api_remove_member", "OR403", ws, owner.id);
    await denied(admin, "api_remove_member", "OR409", ws, admin.id);
    const second = await w.user("second-admin@acme.test");
    await w.sql("insert into workspace_members(workspace_id, user_id, role) values ($1, $2, 'admin')", [ws, second.id]);
    await denied(admin, "api_remove_member", "OR403", ws, second.id);
    await ok(owner, "api_remove_member", ws, second.id);
    await denied(owner, "api_remove_member", "OR409", ws, owner.id);
  });

  it("lets people leave, except the owner", async () => {
    const temp = await w.user("leaver@acme.test");
    await w.sql("insert into workspace_members(workspace_id, user_id, role) values ($1, $2, 'viewer')", [ws, temp.id]);
    await ok(temp, "api_leave_workspace", ws);
    expect(await roleOf(temp.id)).toBeNull();
    await denied(temp, "api_leave_workspace", "OR404", ws);
    await denied(owner, "api_leave_workspace", "OR409", ws);
  });
});

describe("handing a workspace over", () => {
  it("is for owners only, to someone already in, and swaps the roles", async () => {
    const handover = await w.workspace("Handover", owner.id, [{ id: admin.id, role: "admin" }, { id: member.id, role: "member" }]);
    await denied(admin, "api_transfer_ownership", "OR403", handover, admin.id);
    await denied(owner, "api_transfer_ownership", "OR422", handover, owner.id);
    await denied(owner, "api_transfer_ownership", "OR404", handover, stranger.id);
    await ok(owner, "api_transfer_ownership", handover, admin.id);
    expect(await roleOf(admin.id, handover)).toBe("owner");
    expect(await roleOf(owner.id, handover)).toBe("admin");
    expect((await w.sql("select owner_id from workspaces where id = $1", [handover]))[0].owner_id).toBe(admin.id);
    expect((await w.sql("select count(*)::int as n from workspace_members where workspace_id = $1 and role = 'owner'", [handover]))[0].n).toBe(1);
    await denied(owner, "api_transfer_ownership", "OR403", handover, member.id); // no longer the owner
    await ok(admin, "api_transfer_ownership", handover, owner.id);               // and back again
    expect(await roleOf(owner.id, handover)).toBe("owner");
  });
  it("won't give someone more workspaces than BLOOM allows", async () => {
    const target = await w.user("collector@acme.test");
    for (let i = 0; i < 20; i++) await w.workspace(`Mine ${i}`, target.id);
    const gift = await w.workspace("Gift", owner.id, [{ id: target.id, role: "admin" }]);
    await denied(owner, "api_transfer_ownership", "OR409", gift, target.id);
  });
});

describe("renaming and deleting a workspace", () => {
  it("lets owners and admins rename it, and checks the name", async () => {
    const renamed = await ok(admin, "api_rename_workspace", ws, "  Acme Ltd  ");
    expect(renamed).toMatchObject({ id: ws, name: "Acme Ltd", role: "admin" });
    await ok(owner, "api_rename_workspace", ws, "Acme");
    await denied(member, "api_rename_workspace", "OR403", ws, "Mine now");
    await denied(owner, "api_rename_workspace", "OR422", ws, "   ");
    await denied(owner, "api_rename_workspace", "OR422", ws, "x".repeat(121));
    await denied(stranger, "api_rename_workspace", "OR404", ws, "Mine now");
    expect((await w.sql("select name from workspaces where id = $1", [ws]))[0].name).toBe("Acme");
  });

  it("deletes only for the owner, and only once connections are disconnected", async () => {
    const doomed = await w.workspace("Doomed", owner.id, [{ id: admin.id, role: "admin" }]);
    const [integration] = await w.sql("insert into connected_integrations(workspace_id, provider, status, external_account_id) values ($1, 'stripe', 'connected', 'acct_1') returning id", [doomed]);
    await w.sql("insert into customers(workspace_id, integration_id, external_id, name) values ($1, $2, 'cus_1', 'Ada')", [doomed, integration.id]);
    await ok(owner, "api_create_invite", doomed, "ghost@acme.test", "viewer");

    await denied(admin, "api_delete_workspace", "OR403", doomed);
    const blocked = await denied(owner, "api_delete_workspace", "OR409", doomed);
    expect(blocked.ok === false && blocked.message).toMatch(/Disconnect/);
    await w.sql("update connected_integrations set status = 'disconnected' where id = $1", [integration.id]);
    await ok(owner, "api_delete_workspace", doomed);
    for (const t of ["workspaces", "workspace_members", "workspace_invites", "customers", "connected_integrations"]) {
      const col = t === "workspaces" ? "id" : "workspace_id";
      expect((await w.sql(`select count(*)::int as n from ${t} where ${col} = $1`, [doomed]))[0].n, t).toBe(0);
    }
    await denied(owner, "api_delete_workspace", "OR404", doomed);
  });

  it("deletes a demo workspace and everything in it", async () => {
    const demo = await ok(owner, "api_create_demo_workspace");
    expect((await w.sql("select count(*)::int as n from customers where workspace_id = $1", [demo.id]))[0].n).toBeGreaterThan(0);
    await ok(owner, "api_delete_workspace", demo.id);
    expect((await w.sql("select count(*)::int as n from customers where workspace_id = $1", [demo.id]))[0].n).toBe(0);
  });
});

describe("deleting your account", () => {
  it("needs your email typed exactly", async () => {
    const me = await w.user("leaving@acme.test");
    await denied(me, "api_delete_account", "OR422", "");
    await denied(me, "api_delete_account", "OR422", "someone-else@acme.test");
    expect((await w.sql("select count(*)::int as n from auth.users where id = $1", [me.id]))[0].n).toBe(1);
    await ok(me, "api_delete_account", " Leaving@Acme.test ");
    expect((await w.sql("select count(*)::int as n from auth.users where id = $1", [me.id]))[0].n).toBe(0);
  });

  it("is refused while you still own a workspace, and changes nothing when it is", async () => {
    const me = await w.user("busy@acme.test");
    const mine = await w.workspace("Busy", me.id, [{ id: member.id, role: "member" }]);
    const demo = await ok(me, "api_create_demo_workspace");
    const r = await denied(me, "api_delete_account", "OR409", "busy@acme.test");
    expect(r.ok === false && r.message).toMatch(/still own 1 workspace\. Delete it or hand it over/);
    expect((await w.sql("select count(*)::int as n from workspaces where id in ($1, $2)", [mine, demo.id]))[0].n).toBe(2); // the demo survived the refusal

    await ok(me, "api_transfer_ownership", mine, member.id);
    await ok(me, "api_delete_account", "busy@acme.test");
    expect((await w.sql("select count(*)::int as n from auth.users where id = $1", [me.id]))[0].n).toBe(0);
    expect((await w.sql("select count(*)::int as n from workspaces where id = $1", [demo.id]))[0].n).toBe(0);   // sample data goes with the person
    expect((await w.sql("select role from workspace_members where workspace_id = $1 and user_id = $2", [mine, member.id]))[0].role).toBe("owner"); // the team's workspace stays
    expect(await roleOf(me.id, mine)).toBeNull();
  });

  it("keeps invitations they sent, just without their name", async () => {
    const me = await w.user("inviter@acme.test");
    const team = await w.workspace("Inviter's", owner.id, [{ id: me.id, role: "admin" }]);
    const inv = await ok(me, "api_create_invite", team, "friend@acme.test", "viewer");
    await ok(me, "api_delete_account", "inviter@acme.test");
    expect((await w.sql("select invited_by from workspace_invites where id = $1", [inv.id]))[0].invited_by).toBeNull();
  });
});

describe("old invitations", () => {
  let n = 0;
  const invite = async (over: { accepted?: string; revoked?: string; expires?: string }) => {
    const team = await w.workspace(`Invites ${++n}`, owner.id);
    const [row] = await w.sql(
      `insert into workspace_invites(workspace_id, email, role, token_hash, invited_by, expires_at, accepted_at, revoked_at)
       values ($1, $2, 'member', $3, $4, now() + ($5)::interval, case when $6::text is null then null else now() - ($6)::interval end, case when $7::text is null then null else now() - ($7)::interval end) returning id`,
      [team, `someone${n}@else.test`, `hash-${n}-${Math.random()}`, owner.id, over.expires ?? "14 days", over.accepted ?? null, over.revoked ?? null],
    );
    return row.id as string;
  };
  const exists = async (id: string) => (await w.sql("select count(*)::int n from workspace_invites where id = $1", [id]))[0].n === 1;

  it("are deleted once they can no longer be used and have sat for 30 days, and not before", async () => {
    const open = await invite({});
    const expiredLongAgo = await invite({ expires: "-40 days" });
    const expiredRecently = await invite({ expires: "-10 days" });
    const usedLongAgo = await invite({ accepted: "40 days", expires: "-26 days" });
    const usedRecently = await invite({ accepted: "5 days" });
    const cancelledLongAgo = await invite({ revoked: "45 days", expires: "-31 days" });
    const cancelledRecently = await invite({ revoked: "2 days" });

    const removed = (await w.sql("select public.svc_purge_old_invites(30) as n"))[0].n;
    expect(removed).toBeGreaterThanOrEqual(3);
    for (const [name, id] of Object.entries({ expiredLongAgo, usedLongAgo, cancelledLongAgo })) expect(await exists(id), name).toBe(false);
    for (const [name, id] of Object.entries({ open, expiredRecently, usedRecently, cancelledRecently })) expect(await exists(id), name).toBe(true);
    expect((await w.sql("select public.svc_purge_old_invites(30) as n"))[0].n).toBe(0); // nothing left to do
  });

  it("is for the BLOOM server only", async () => {
    await expect(w.asUser(owner.id, (q) => q("select public.svc_purge_old_invites(30)"))).rejects.toMatchObject({ code: "42501" });
  });
});

describe("access that stays revoked", () => {
  const connection = async (provider: string, status: string) => {
    const row = await w.workspace(`${provider}-${status}-${Math.random().toString(36).slice(2, 7)}`, owner.id);
    const [i] = await w.sql("insert into connected_integrations(workspace_id, provider, status, external_account_id) values ($1, $2, $3, $4) returning id", [row, provider, status, `ext-${row}`]);
    await w.sql("insert into channels(workspace_id, integration_id, external_id, title) values ($1, $2, 'UC1', 'My channel')", [row, i.id]);
    return { ws: row, id: i.id as string };
  };
  const stateOf = async (id: string) => (await w.sql("select status, error_since from connected_integrations where id = $1", [id]))[0];

  it("remembers when a connection started failing, and forgets once it works again", async () => {
    const c = await connection("youtube", "connected");
    expect((await stateOf(c.id)).error_since).toBeNull();
    await w.sql("update connected_integrations set status = 'error', last_error = 'Google no longer lets BLOOM in.' where id = $1", [c.id]);
    const first = (await stateOf(c.id)).error_since;
    expect(first).not.toBeNull();
    await w.sql("update connected_integrations set last_error = 'Still failing.' where id = $1", [c.id]);
    expect((await stateOf(c.id)).error_since).toEqual(first); // the clock keeps running while it keeps failing
    await w.sql("update connected_integrations set status = 'connected' where id = $1", [c.id]);
    expect((await stateOf(c.id)).error_since).toBeNull();
  });

  it("deletes YouTube data once access has stayed revoked past the deadline, and only then", async () => {
    const stale = await connection("youtube", "error");
    const recent = await connection("youtube", "error");
    const healthy = await connection("youtube", "connected");
    const otherProvider = await connection("stripe", "error");
    await w.sql("update connected_integrations set error_since = now() - interval '26 days' where id in ($1, $2)", [stale.id, otherProvider.id]);
    await w.sql("update connected_integrations set error_since = now() - interval '10 days' where id = $1", [recent.id]);

    expect((await w.sql("select public.svc_purge_revoked(25) as r"))[0].r).toEqual({ youtube_purged: 1 });
    expect((await stateOf(stale.id)).status).toBe("disconnected");
    expect((await w.sql("select count(*)::int as n from channels where workspace_id = $1", [stale.ws]))[0].n).toBe(0);
    for (const kept of [recent, healthy, otherProvider]) {
      expect((await w.sql("select count(*)::int as n from channels where workspace_id = $1", [kept.ws]))[0].n, "kept").toBe(1);
    }
    expect((await stateOf(otherProvider.id)).status).toBe("error");
    expect((await w.sql("select public.svc_purge_revoked(25) as r"))[0].r).toEqual({ youtube_purged: 0 });
  });

  it("is for the BLOOM server only", async () => {
    await expect(w.asUser(owner.id, (q) => q("select public.svc_purge_revoked(25)"))).rejects.toMatchObject({ code: "42501" });
  });

  it("keeps the health snapshot for the BLOOM server too, and it holds nothing but a date and a yes/no", async () => {
    await expect(w.asUser(owner.id, (q) => q("select public.svc_health()"))).rejects.toMatchObject({ code: "42501" });
    const snapshot = (await w.sql("select public.svc_health() as h"))[0].h;
    expect(Object.keys(snapshot).sort()).toEqual(["last_sync_at", "migration", "youtube_overdue"]);
    expect(snapshot.migration).toBe(7);
    expect(typeof snapshot.youtube_overdue).toBe("boolean");
  });

  it("shows the date a failing connection started failing on the integrations list", async () => {
    const c = await connection("youtube", "error");
    const list = await ok(owner, "api_integrations", c.ws);
    expect(list[0]).toMatchObject({ id: c.id, status: "error" });
    expect(typeof list[0].error_since).toBe("string");
  });
});
