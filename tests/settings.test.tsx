import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, setRpc } from "../src/api/client";
import { setServerFetch } from "../src/api/server";
import type { Integration, Invite, Member, Workspace } from "../src/api/types";
import { SettingsPage } from "../src/features/settings/SettingsPage";
import { dateLong } from "../src/lib/format";
import { IDS, integration, json, workspace, WS } from "./fixtures/integrations";

const cur = vi.hoisted(() => ({ ws: null as unknown, auth: null as unknown }));
vi.mock("../src/workspace/WorkspaceContext", () => ({ useWorkspace: () => ({ workspace: cur.ws, workspaces: [cur.ws] }) }));
vi.mock("../src/auth/AuthProvider", () => ({ useAuth: () => cur.auth }));
vi.mock("../src/auth/supabase", () => ({ supabase: { auth: { getSession: async () => ({ data: { session: { access_token: "tok" } } }) } } }));

const ME = "a0000000-0000-4000-8000-000000000001", BO = "b0000000-0000-4000-8000-000000000002";
const CY = "c0000000-0000-4000-8000-000000000003", DI = "d0000000-0000-4000-8000-000000000004";
const INVITE_ID = "11111111-2222-4333-8444-555555555555";
const TOKEN = "ab".repeat(32);

const member = (user_id: string, email: string, role: Member["role"], is_you = false): Member => ({ user_id, email, role, joined_at: "2026-02-03T10:00:00Z", is_you });
const invite = (over: Partial<Invite> = {}): Invite => ({ id: INVITE_ID, email: "waiting@x.co", role: "member", created_at: "2026-12-05T10:00:00Z", expires_at: "2026-12-19T10:00:00Z", expired: false, ...over });

let members: Member[] = [];
let invites: Invite[] = [];
let integrations: Integration[] = [];
let workspaces: Workspace[] = [];
let failures: Record<string, Error> = {};
let failDisconnect: string | null = null;
const rpcCalls: { fn: string; args: Record<string, unknown> }[] = [];
const serverCalls: { path: string; body: any }[] = [];
const events: string[] = [];
const callsOf = (fn: string) => rpcCalls.filter((c) => c.fn === fn);
const auth = { email: "owner@acme.co", setPassword: vi.fn(async (_p: string): Promise<string | null> => null), signOut: vi.fn(async () => {}) };

beforeEach(() => {
  cur.ws = workspace();
  cur.auth = auth;
  auth.setPassword.mockClear(); auth.signOut.mockClear();
  members = [member(ME, "owner@acme.co", "owner", true), member(BO, "bo@acme.co", "admin"), member(CY, "cy@acme.co", "viewer")];
  invites = []; integrations = []; failures = {}; failDisconnect = null;
  workspaces = [{ ...workspace(), id: WS, name: "Acme", role: "owner" }];
  rpcCalls.length = 0; serverCalls.length = 0; events.length = 0;
  setRpc(async (fn, args) => {
    rpcCalls.push({ fn, args }); events.push(`rpc:${fn}`);
    if (failures[fn]) throw failures[fn];
    switch (fn) {
      case "api_list_members": return members;
      case "api_list_invites": return invites;
      case "api_integrations": return integrations;
      case "api_list_workspaces": return workspaces;
      case "api_create_invite": {
        const made = { id: INVITE_ID, email: String(args.p_email), role: args.p_role as Invite["role"], expires_at: "2026-12-21T10:00:00Z", token: TOKEN };
        invites = [...invites, invite({ id: made.id, email: made.email, role: made.role, expires_at: made.expires_at })];
        return made;
      }
      case "api_revoke_invite": invites = invites.filter((i) => i.id !== args.p_id); return null;
      case "api_set_member_role": members = members.map((m) => (m.user_id === args.p_user ? { ...m, role: args.p_role as Member["role"] } : m)); return null;
      case "api_remove_member": members = members.filter((m) => m.user_id !== args.p_user); return null;
      default: return null;
    }
  });
  setServerFetch((async (url: string, init: RequestInit) => {
    const path = url.replace("/api/integrations", "");
    serverCalls.push({ path, body: init.body ? JSON.parse(init.body as string) : undefined });
    events.push(`server:${path}`);
    if (path.startsWith("/disconnect__")) return path === failDisconnect ? json({ error: { message: "The provider said no." } }, 502) : json({ status: "disconnected" });
    return json({});
  }) as unknown as typeof fetch);
});
afterEach(() => { setRpc(null); setServerFetch(null); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function Where() { const l = useLocation(); return <output data-testid="where">{l.pathname}</output>; }
function show() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[`/${WS}/settings`]}>
        <Where />
        <Routes>
          <Route path="/:ws/settings" element={<SettingsPage />} />
          <Route path="/" element={<p>Home</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
const rowOf = (email: string) => screen.getByText(email).closest("tr") as HTMLElement;
const optionsOf = (select: HTMLElement) => within(select).getAllByRole("option").map((o) => o.textContent);
const dialog = (name: string) => within(screen.getByRole("dialog", { name }));
const asRole = (role: Member["role"], over: Partial<Workspace> = {}) => { cur.ws = workspace({ role, ...over }); };

describe("Settings: the team table", () => {
  it("shows everyone with their role, marks you, and lets an owner change or remove anyone but themselves", async () => {
    show();
    expect(await screen.findByText("3 people in this workspace")).toBeInTheDocument();
    expect(within(rowOf("owner@acme.co")).getByText("You")).toBeInTheDocument();
    expect(within(rowOf("owner@acme.co")).queryByRole("combobox")).toBeNull(); // not your own role
    expect(within(rowOf("owner@acme.co")).queryByRole("button")).toBeNull();
    const bo = screen.getByRole("combobox", { name: "Role for bo@acme.co" });
    expect(bo).toHaveValue("admin");
    expect(optionsOf(bo)).toEqual(["Admin", "Member", "Viewer"]); // an owner can make admins, but nobody is made an owner here
    expect(screen.getByRole("button", { name: "Remove cy@acme.co" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Remove owner@acme.co" })).toBeNull();
  });

  it("changes a role through the database function and shows the new role", async () => {
    show();
    await screen.findByText("cy@acme.co");
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Role for cy@acme.co" }), "member");
    await waitFor(() => expect(callsOf("api_set_member_role")).toEqual([{ fn: "api_set_member_role", args: { p_ws: WS, p_user: CY, p_role: "member" } }]));
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Role for cy@acme.co" })).toHaveValue("member"));
  });

  it("asks before removing someone, and does nothing if you say no", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    show();
    await screen.findByText("cy@acme.co");
    await userEvent.click(screen.getByRole("button", { name: "Remove cy@acme.co" }));
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("cy@acme.co"));
    expect(callsOf("api_remove_member")).toHaveLength(0);
    confirm.mockReturnValue(true);
    await userEvent.click(screen.getByRole("button", { name: "Remove cy@acme.co" }));
    await waitFor(() => expect(callsOf("api_remove_member")).toEqual([{ fn: "api_remove_member", args: { p_ws: WS, p_user: CY } }]));
    await waitFor(() => expect(screen.queryByText("cy@acme.co")).toBeNull());
    expect(screen.getByText("2 people in this workspace")).toBeInTheDocument();
  });

  it("shows the database's reason when a change is refused", async () => {
    failures.api_set_member_role = new ApiError(403, "Only the owner can do that.");
    show();
    await screen.findByText("cy@acme.co");
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Role for cy@acme.co" }), "member");
    expect(await screen.findByRole("alert")).toHaveTextContent("Only the owner can do that.");
  });

  it("explains what each role can do", async () => {
    show();
    await screen.findByText("cy@acme.co");
    const legend = within(screen.getByText("What can each role do?").closest("details") as HTMLElement);
    expect(legend.getAllByText(/^(Owner|Admin|Member|Viewer)\.$/).map((b) => b.textContent)).toEqual(["Owner.", "Admin.", "Member.", "Viewer."]);
    expect(legend.getByText(/Everything, including inviting admins, handing the workspace over and deleting it\./)).toBeInTheDocument();
    expect(legend.getByText(/Connects and disconnects services, sees banking, renames the workspace/)).toBeInTheDocument();
    expect(legend.getByText(/Can log expenses|can log expenses/)).toBeInTheDocument();
    expect(legend.getByText(/Sees everything except banking\. Can't change anything\./)).toBeInTheDocument();
  });

  it("an admin can only manage members and viewers, and only offers those roles", async () => {
    asRole("admin");
    members = [member(BO, "owner@acme.co", "owner"), member(ME, "me@acme.co", "admin", true), member(DI, "di@acme.co", "admin"), member(CY, "cy@acme.co", "viewer")];
    show();
    await screen.findByText("cy@acme.co");
    expect(screen.getByRole("combobox", { name: "Role for cy@acme.co" })).toBeInTheDocument();
    expect(optionsOf(screen.getByRole("combobox", { name: "Role for cy@acme.co" }))).toEqual(["Member", "Viewer"]);
    for (const email of ["owner@acme.co", "me@acme.co", "di@acme.co"]) expect(within(rowOf(email)).queryByRole("combobox")).toBeNull();
    expect(screen.queryByRole("button", { name: "Remove di@acme.co" })).toBeNull(); // another admin
    expect(screen.queryByRole("button", { name: "Hand over ownership" })).toBeNull();
  });

  it.each(["member", "viewer"] as const)("a %s sees the team but can change nothing and cannot invite", async (role) => {
    asRole(role);
    members = [member(BO, "owner@acme.co", "owner"), member(ME, "me@acme.co", role, true)];
    show();
    await screen.findByText("owner@acme.co");
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Remove / })).toBeNull();
    expect(screen.queryByText("Invite someone")).toBeNull();
    expect(callsOf("api_list_invites")).toHaveLength(0); // open invitations are for owners and admins only
    expect(screen.queryByRole("button", { name: "Hand over ownership" })).toBeNull();
  });

  it("says so when the team can't be loaded, and retries", async () => {
    failures.api_list_members = new ApiError(500, "The database is missing a BLOOM function. Run migrations/0007_team_and_account.sql in the Supabase SQL Editor, then refresh.");
    show();
    expect(await screen.findByText(/Run migrations\/0007_team_and_account\.sql/)).toBeInTheDocument();
    delete failures.api_list_members;
    await userEvent.click(screen.getByRole("button", { name: /try again|retry/i }));
    expect(await screen.findByText("cy@acme.co")).toBeInTheDocument();
  });
});

describe("Settings: inviting people", () => {
  it("makes a private link, shows it once, and copies it", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    show();
    await screen.findByText("No one is waiting to join.");
    const button = screen.getByRole("button", { name: "Create invite link" });
    expect(button).toBeDisabled(); // needs an address first
    await userEvent.type(screen.getByLabelText("Their email"), "  new@x.co ");
    await userEvent.click(button);
    await waitFor(() => expect(callsOf("api_create_invite")).toEqual([{ fn: "api_create_invite", args: { p_ws: WS, p_email: "new@x.co", p_role: "member" } }]));
    const link = `${window.location.origin}/invite/${TOKEN}`;
    expect(await screen.findByLabelText("Invitation link")).toHaveValue(link);
    expect(screen.getByText(/It works once, only for/)).toHaveTextContent(`until ${dateLong("2026-12-21T10:00:00Z")}`);
    expect(screen.getByLabelText("Their email")).toHaveValue(""); // ready for the next one
    await userEvent.click(screen.getByRole("button", { name: /Copy link/ }));
    expect(writeText).toHaveBeenCalledWith(link);
    expect(await screen.findByRole("button", { name: /Copied/ })).toBeInTheDocument();
    // it now waits to be used, and can be cancelled
    expect(await screen.findByRole("button", { name: "Cancel invitation for new@x.co" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByLabelText("Invitation link")).toBeNull();
  });

  it("doesn't pretend it copied when the browser refuses", async () => {
    Object.defineProperty(navigator, "clipboard", { value: { writeText: vi.fn(async () => { throw new Error("denied"); }) }, configurable: true });
    show();
    await screen.findByText("No one is waiting to join.");
    await userEvent.type(screen.getByLabelText("Their email"), "new@x.co");
    await userEvent.click(screen.getByRole("button", { name: "Create invite link" }));
    await userEvent.click(await screen.findByRole("button", { name: /Copy link/ }));
    expect(screen.getByRole("button", { name: /Copy link/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Copied/ })).toBeNull();
    expect(screen.getByLabelText("Invitation link")).toHaveValue(`${window.location.origin}/invite/${TOKEN}`); // still there to copy by hand
  });

  it("lets an owner pick any role but an admin only member or viewer, and describes the choice", async () => {
    show();
    await screen.findByText("No one is waiting to join.");
    const role = screen.getByLabelText("Role");
    expect(optionsOf(role)).toEqual(["Admin", "Member", "Viewer"]);
    expect(role).toHaveValue("member");
    await userEvent.selectOptions(role, "viewer");
    expect(screen.getByText(/^Viewer: Sees everything except banking\. Can't change anything\./)).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText("Their email"), "v@x.co");
    await userEvent.click(screen.getByRole("button", { name: "Create invite link" }));
    await waitFor(() => expect(callsOf("api_create_invite")[0]?.args).toEqual({ p_ws: WS, p_email: "v@x.co", p_role: "viewer" }));
  });

  it("offers an admin only member and viewer", async () => {
    asRole("admin");
    members = [member(BO, "owner@acme.co", "owner"), member(ME, "me@acme.co", "admin", true)];
    show();
    await screen.findByText("No one is waiting to join.");
    expect(optionsOf(screen.getByLabelText("Role"))).toEqual(["Member", "Viewer"]);
  });

  it("lists open invitations with their deadline, marks expired ones, and cancels one", async () => {
    invites = [invite(), invite({ id: "22222222-2222-4333-8444-555555555555", email: "late@x.co", role: "viewer", expired: true, expires_at: "2026-11-01T10:00:00Z" })];
    show();
    expect(await screen.findByText("Waiting to join")).toBeInTheDocument();
    const open = rowOf("waiting@x.co");
    expect(within(open).getByText("Member")).toBeInTheDocument();
    expect(within(open).getByText(dateLong("2026-12-19T10:00:00Z"))).toBeInTheDocument();
    expect(within(rowOf("late@x.co")).getByText("Expired")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Cancel invitation for waiting@x.co" }));
    await waitFor(() => expect(callsOf("api_revoke_invite")).toEqual([{ fn: "api_revoke_invite", args: { p_ws: WS, p_id: INVITE_ID } }]));
    await waitFor(() => expect(screen.queryByText("waiting@x.co")).toBeNull());
    expect(screen.getByText("late@x.co")).toBeInTheDocument();
  });

  it("shows why an invitation couldn't be made", async () => {
    failures.api_create_invite = new ApiError(409, "That person is already in this workspace.");
    show();
    await screen.findByText("No one is waiting to join.");
    await userEvent.type(screen.getByLabelText("Their email"), "bo@acme.co");
    await userEvent.click(screen.getByRole("button", { name: "Create invite link" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("That person is already in this workspace.");
    expect(screen.queryByLabelText("Invitation link")).toBeNull();
  });

  it("explains that demo workspaces can't invite anyone, and offers no team changes there", async () => {
    asRole("owner", { is_demo: true });
    show();
    await screen.findByText("cy@acme.co");
    expect(screen.getByText(/Demo workspaces hold sample data and are only for you/)).toBeInTheDocument();
    expect(screen.queryByLabelText("Their email")).toBeNull();
    expect(screen.queryByRole("combobox", { name: /^Role for/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Remove / })).toBeNull();
    expect(screen.queryByRole("button", { name: "Hand over ownership" })).toBeNull();
    expect(callsOf("api_list_invites")).toHaveLength(0);
  });
});

describe("Settings: handing over ownership", () => {
  it("lets the owner choose someone else, and only then enables the button", async () => {
    show();
    await screen.findByText("cy@acme.co");
    await userEvent.click(screen.getByRole("button", { name: "Hand over ownership" }));
    const d = dialog("Hand over ownership");
    const who = d.getByLabelText("New owner");
    expect(optionsOf(who)).toEqual(["Choose someone…", "bo@acme.co (Admin)", "cy@acme.co (Viewer)"]); // never yourself
    expect(d.getByRole("button", { name: /^Hand over to/ })).toBeDisabled();
    await userEvent.selectOptions(who, BO);
    await userEvent.click(d.getByRole("button", { name: "Hand over to bo@acme.co" }));
    await waitFor(() => expect(callsOf("api_transfer_ownership")).toEqual([{ fn: "api_transfer_ownership", args: { p_ws: WS, p_user: BO } }]));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("is not offered when you are the only person", async () => {
    members = [member(ME, "owner@acme.co", "owner", true)];
    show();
    await screen.findByText("1 person in this workspace");
    expect(screen.queryByRole("button", { name: "Hand over ownership" })).toBeNull();
  });

  it("shows the reason if the hand-over is refused", async () => {
    failures.api_transfer_ownership = new ApiError(409, "That person already owns 20 workspaces.");
    show();
    await screen.findByText("cy@acme.co");
    await userEvent.click(screen.getByRole("button", { name: "Hand over ownership" }));
    const d = dialog("Hand over ownership");
    await userEvent.selectOptions(d.getByLabelText("New owner"), CY);
    await userEvent.click(d.getByRole("button", { name: /^Hand over to/ }));
    expect(await d.findByRole("alert")).toHaveTextContent("That person already owns 20 workspaces.");
  });
});

describe("Settings: this workspace", () => {
  it("lets an owner rename it, trimming the name, and only when it changed", async () => {
    show();
    const name = await screen.findByLabelText("Workspace name");
    expect(name).toHaveValue("Acme");
    expect(screen.getByRole("button", { name: "Save name" })).toBeDisabled();
    await userEvent.clear(name);
    expect(screen.getByRole("button", { name: "Save name" })).toBeDisabled(); // not empty
    await userEvent.type(name, "  Acme Studio ");
    await userEvent.click(screen.getByRole("button", { name: "Save name" }));
    await waitFor(() => expect(callsOf("api_rename_workspace")).toEqual([{ fn: "api_rename_workspace", args: { p_ws: WS, p_name: "Acme Studio" } }]));
  });

  it("shows the reason a rename failed", async () => {
    failures.api_rename_workspace = new ApiError(403, "Only owners and admins can rename a workspace.");
    show();
    await userEvent.type(await screen.findByLabelText("Workspace name"), "x");
    await userEvent.click(screen.getByRole("button", { name: "Save name" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Only owners and admins can rename a workspace.");
  });

  it("shows your role and when the workspace was made", async () => {
    asRole("viewer");
    members = [member(BO, "owner@acme.co", "owner"), member(ME, "me@acme.co", "viewer", true)];
    show();
    await screen.findByText("owner@acme.co");
    expect(screen.queryByLabelText("Workspace name")).toBeNull(); // read-only for a viewer
    expect(screen.getByText("Acme")).toBeInTheDocument();
    expect(screen.getByText("Your role").nextElementSibling).toHaveTextContent("Viewer");
    expect(screen.getByText(dateLong("2026-01-01T00:00:00Z"))).toBeInTheDocument();
  });

  it("an owner deletes a workspace only after typing its name, disconnecting each service first", async () => {
    integrations = [
      integration({ provider: "stripe", display_name: "Acme Stripe" }),
      integration({ provider: "github", status: "error" }),
      integration({ provider: "shopify", status: "disconnected" }), // already gone: nothing to do
    ];
    show();
    await screen.findByText("cy@acme.co");
    await userEvent.click(screen.getByRole("button", { name: "Delete workspace…" }));
    const d = dialog("Delete workspace");
    expect(await d.findByText(/BLOOM first disconnects all 2 connected services \(Acme Stripe, GitHub\)/)).toBeInTheDocument();
    const confirmButton = d.getByRole("button", { name: "Delete forever" });
    expect(confirmButton).toBeDisabled();
    await userEvent.type(d.getByLabelText('Type "Acme" to confirm'), "acme");
    expect(confirmButton).toBeDisabled(); // case matters
    await userEvent.clear(d.getByLabelText('Type "Acme" to confirm'));
    await userEvent.type(d.getByLabelText('Type "Acme" to confirm'), "Acme");
    await userEvent.click(confirmButton);
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent(/^\/$/));
    // every live connection was cut off, with its imported data, before the database was asked to delete anything
    expect(serverCalls.map((c) => c.path).sort()).toEqual([`/disconnect__${IDS.github}`, `/disconnect__${IDS.stripe}`].sort());
    expect(serverCalls.every((c) => c.body.delete_data === true && c.body.workspace_id === WS)).toBe(true);
    const order = events.filter((e) => e.startsWith("server:") || e === "rpc:api_delete_workspace");
    expect(order.at(-1)).toBe("rpc:api_delete_workspace");
    expect(order.slice(0, -1).every((e) => e.startsWith("server:"))).toBe(true);
    expect(callsOf("api_delete_workspace")).toEqual([{ fn: "api_delete_workspace", args: { p_ws: WS } }]);
  });

  it("deletes nothing if a service can't be disconnected, and says which", async () => {
    integrations = [integration({ provider: "stripe", display_name: "Acme Stripe" })];
    failDisconnect = `/disconnect__${IDS.stripe}`;
    show();
    await screen.findByText("cy@acme.co");
    await userEvent.click(screen.getByRole("button", { name: "Delete workspace…" }));
    const d = dialog("Delete workspace");
    await userEvent.type(await d.findByLabelText('Type "Acme" to confirm'), "Acme");
    await userEvent.click(d.getByRole("button", { name: "Delete forever" }));
    expect(await d.findByRole("alert")).toHaveTextContent("Couldn't disconnect Acme Stripe first, so nothing was deleted. The provider said no.");
    expect(callsOf("api_delete_workspace")).toHaveLength(0);
    expect(screen.getByTestId("where")).toHaveTextContent(`/${WS}/settings`);
  });

  it("shows the database's refusal when it will not delete", async () => {
    failures.api_delete_workspace = new ApiError(409, "Disconnect this workspace's connections first.");
    show();
    await screen.findByText("cy@acme.co");
    await userEvent.click(screen.getByRole("button", { name: "Delete workspace…" }));
    const d = dialog("Delete workspace");
    await userEvent.type(await d.findByLabelText('Type "Acme" to confirm'), "Acme");
    await userEvent.click(d.getByRole("button", { name: "Delete forever" }));
    expect(await d.findByRole("alert")).toHaveTextContent("Disconnect this workspace's connections first.");
  });

  it("can be backed out of", async () => {
    show();
    await screen.findByText("cy@acme.co");
    await userEvent.click(screen.getByRole("button", { name: "Delete workspace…" }));
    await userEvent.click(dialog("Delete workspace").getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(callsOf("api_delete_workspace")).toHaveLength(0);
  });

  it("a demo workspace is deleted through the demo function, with no services to disconnect", async () => {
    asRole("owner", { is_demo: true, name: "Sample" });
    show();
    await screen.findByText("cy@acme.co");
    expect(screen.getByText("A demo workspace: sample data, only visible to you.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Delete workspace…" }));
    const d = dialog("Delete workspace");
    await userEvent.type(d.getByLabelText('Type "Sample" to confirm'), "Sample");
    await userEvent.click(d.getByRole("button", { name: "Delete forever" }));
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent(/^\/$/));
    expect(callsOf("api_delete_demo_workspace")).toEqual([{ fn: "api_delete_demo_workspace", args: { p_ws: WS } }]);
    expect(callsOf("api_delete_workspace")).toHaveLength(0);
    expect(serverCalls).toHaveLength(0);
  });

  it("anyone but the owner can leave instead, after confirming", async () => {
    asRole("member");
    members = [member(BO, "owner@acme.co", "owner"), member(ME, "me@acme.co", "member", true)];
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    show();
    await screen.findByText("owner@acme.co");
    expect(screen.queryByRole("button", { name: "Delete workspace…" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Leave workspace" }));
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("Leave Acme?"));
    expect(callsOf("api_leave_workspace")).toHaveLength(0);
    confirm.mockReturnValue(true);
    await userEvent.click(screen.getByRole("button", { name: "Leave workspace" }));
    await waitFor(() => expect(callsOf("api_leave_workspace")).toEqual([{ fn: "api_leave_workspace", args: { p_ws: WS } }]));
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent(/^\/$/));
  });

  it("shows why you can't leave", async () => {
    asRole("admin");
    members = [member(BO, "owner@acme.co", "owner"), member(ME, "me@acme.co", "admin", true)];
    failures.api_leave_workspace = new ApiError(409, "The owner can't leave. Hand the workspace over first.");
    vi.spyOn(window, "confirm").mockReturnValue(true);
    show();
    await screen.findByText("owner@acme.co");
    await userEvent.click(screen.getByRole("button", { name: "Leave workspace" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("The owner can't leave. Hand the workspace over first.");
    expect(screen.getByTestId("where")).toHaveTextContent(`/${WS}/settings`);
  });
});

describe("Settings: your account", () => {
  const newPassword = () => screen.getByLabelText("New password");
  const confirmPassword = () => screen.getByLabelText("Confirm new password");
  const update = () => screen.getByRole("button", { name: "Update password" });

  it("shows who you are signed in as", async () => {
    show();
    expect(await screen.findByText("Signed in as owner@acme.co")).toBeInTheDocument();
  });

  it("checks the new password before sending it anywhere", async () => {
    show();
    await screen.findByText("cy@acme.co");
    expect(update()).toBeDisabled(); // nothing typed yet
    await userEvent.type(newPassword(), "short");
    await userEvent.type(confirmPassword(), "short");
    await userEvent.click(update());
    expect(await screen.findByRole("alert")).toHaveTextContent("Use at least 8 characters.");
    await userEvent.clear(newPassword()); await userEvent.clear(confirmPassword());
    await userEvent.type(newPassword(), "long enough 1");
    await userEvent.type(confirmPassword(), "long enough 2");
    await userEvent.click(update());
    expect(await screen.findByRole("alert")).toHaveTextContent("The two passwords don't match.");
    expect(auth.setPassword).not.toHaveBeenCalled();
  });

  it("changes the password, says so, and clears the boxes", async () => {
    show();
    await screen.findByText("cy@acme.co");
    await userEvent.type(newPassword(), "long enough 1");
    await userEvent.type(confirmPassword(), "long enough 1");
    await userEvent.click(update());
    expect(await screen.findByText("Password updated.")).toHaveAttribute("role", "status");
    expect(auth.setPassword).toHaveBeenCalledWith("long enough 1");
    expect(newPassword()).toHaveValue(""); expect(confirmPassword()).toHaveValue("");
  });

  it("shows what the sign-in service said when it refuses", async () => {
    auth.setPassword.mockResolvedValueOnce("New password should be different from the old password.");
    show();
    await screen.findByText("cy@acme.co");
    await userEvent.type(newPassword(), "long enough 1");
    await userEvent.type(confirmPassword(), "long enough 1");
    await userEvent.click(update());
    expect(await screen.findByRole("alert")).toHaveTextContent("New password should be different from the old password.");
    expect(newPassword()).toHaveValue("long enough 1"); // kept, so it can be fixed
  });

  it("won't delete an account that still owns a real workspace, and points to it", async () => {
    workspaces = [{ ...workspace(), id: WS, name: "Acme", role: "owner" }, { ...workspace(), id: "22222222-2222-4222-8222-222222222222", name: "Sample", role: "owner", is_demo: true }];
    show();
    await screen.findByText("cy@acme.co");
    await userEvent.click(screen.getByRole("button", { name: /^Delete account/ }));
    const d = dialog("Delete your account");
    expect(await d.findByText(/You still own a workspace/)).toHaveTextContent("Acme"); // the demo one doesn't count
    expect(d.getByText(/You still own a workspace/)).not.toHaveTextContent("Sample");
    expect(d.queryByRole("button", { name: "Delete my account" })).toBeNull();
    expect(d.getByRole("link", { name: "Open Acme" })).toHaveAttribute("href", `/${WS}/settings`);
    expect(d.getByRole("button", { name: "Close" })).toBeInTheDocument();
    expect(callsOf("api_delete_account")).toHaveLength(0);
  });

  it("names several owned workspaces", async () => {
    workspaces = [{ ...workspace(), id: WS, name: "Acme", role: "owner" }, { ...workspace(), id: "22222222-2222-4222-8222-222222222222", name: "Side project", role: "owner" }];
    show();
    await screen.findByText("cy@acme.co");
    await userEvent.click(screen.getByRole("button", { name: /^Delete account/ }));
    expect(await dialog("Delete your account").findByText(/You still own 2 workspaces/)).toHaveTextContent("Acme, Side project");
  });

  it("deletes the account only after the email is typed, then signs out", async () => {
    workspaces = [{ ...workspace(), id: WS, name: "Acme", role: "member" }, { ...workspace(), id: "22222222-2222-4222-8222-222222222222", name: "Sample", role: "owner", is_demo: true }];
    show();
    await screen.findByText("cy@acme.co");
    await userEvent.click(screen.getByRole("button", { name: /^Delete account/ }));
    const d = dialog("Delete your account");
    const button = await d.findByRole("button", { name: "Delete my account" });
    expect(button).toBeDisabled();
    await userEvent.type(d.getByLabelText("Type owner@acme.co to confirm"), "someone@else.co");
    expect(button).toBeDisabled();
    await userEvent.clear(d.getByLabelText("Type owner@acme.co to confirm"));
    await userEvent.type(d.getByLabelText("Type owner@acme.co to confirm"), " Owner@Acme.co ");
    expect(button).toBeEnabled(); // case and stray spaces don't matter
    await userEvent.click(button);
    await waitFor(() => expect(callsOf("api_delete_account")).toEqual([{ fn: "api_delete_account", args: { p_confirm_email: "Owner@Acme.co" } }]));
    await waitFor(() => expect(auth.signOut).toHaveBeenCalledTimes(1));
  });

  it("stays signed in and shows the reason if the account can't be deleted", async () => {
    workspaces = [{ ...workspace(), id: WS, name: "Acme", role: "viewer" }];
    failures.api_delete_account = new ApiError(409, "You still own 1 workspace. Delete it or hand it over to someone else first.");
    show();
    await screen.findByText("cy@acme.co");
    await userEvent.click(screen.getByRole("button", { name: /^Delete account/ }));
    const d = dialog("Delete your account");
    await userEvent.type(await d.findByLabelText("Type owner@acme.co to confirm"), "owner@acme.co");
    await userEvent.click(d.getByRole("button", { name: "Delete my account" }));
    expect(await d.findByRole("alert")).toHaveTextContent("You still own 1 workspace.");
    expect(auth.signOut).not.toHaveBeenCalled();
  });
});

describe("Settings: your data", () => {
  it("points to the policies, to Integrations for disconnecting, and to a contact for deletion requests", async () => {
    show();
    await screen.findByText("cy@acme.co");
    expect(screen.getByRole("link", { name: "Privacy Policy" })).toHaveAttribute("href", "/privacy.html");
    expect(screen.getByRole("link", { name: "Terms of Service" })).toHaveAttribute("href", "/terms.html");
    expect(screen.getByRole("link", { name: "Integrations" })).toHaveAttribute("href", `/${WS}/integrations`);
    expect(screen.getByRole("link", { name: "f03623090@gmail.com" })).toHaveAttribute("href", "mailto:f03623090@gmail.com");
  });
});
