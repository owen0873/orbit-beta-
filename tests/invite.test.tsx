import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, setRpc } from "../src/api/client";
import type { InvitePreview } from "../src/api/types";
import { AcceptInvite, InviteSignIn } from "../src/features/settings/AcceptInvite";
import { forgetInvite, INVITE_TOKEN, pendingInvite, rememberInvite } from "../src/features/settings/pendingInvite";
import { workspace, WS } from "./fixtures/integrations";

const cur = vi.hoisted(() => ({ auth: null as unknown }));
vi.mock("../src/auth/AuthProvider", () => ({ useAuth: () => cur.auth }));
vi.mock("../src/auth/supabase", () => ({ supabaseConfigured: true, supabase: { auth: { getSession: async () => ({ data: { session: { access_token: "tok" } } }) } } }));
vi.mock("../src/marketing/GlassScene", () => ({ default: () => null })); // the 3D backdrop needs WebGL

const TOKEN = "0123456789abcdef".repeat(4); // what a real link carries: 64 hex characters
const KEY = "bloom.invite";

describe("remembering an invitation across a sign-up", () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it("keeps a real token until it is forgotten", () => {
    expect(pendingInvite()).toBeNull();
    rememberInvite(TOKEN);
    expect(pendingInvite()).toBe(TOKEN);
    forgetInvite();
    expect(pendingInvite()).toBeNull();
  });

  it("refuses anything that isn't shaped like a token, so a made-up address can't plant something", () => {
    for (const bad of ["", "abc", TOKEN.toUpperCase(), TOKEN + "0", TOKEN.slice(1), `${TOKEN.slice(0, 63)}g`, "../../etc/passwd"]) {
      rememberInvite(bad);
      expect(localStorage.getItem(KEY)).toBeNull();
    }
    expect(INVITE_TOKEN.test(TOKEN)).toBe(true);
  });

  it("ignores something odd that is already in storage", () => {
    localStorage.setItem(KEY, "<script>");
    expect(pendingInvite()).toBeNull();
  });

  it("keeps working when the browser blocks storage", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => { throw new Error("blocked"); });
    expect(() => rememberInvite(TOKEN)).not.toThrow();
    expect(pendingInvite()).toBeNull();
    expect(() => forgetInvite()).not.toThrow();
  });
});

function Where() { const l = useLocation(); return <output data-testid="where">{l.pathname}</output>; }
const tree = (path: string, ui: React.ReactNode) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[path]}>
        <Where />
        <Routes>
          <Route path="/invite/:token" element={ui} />
          <Route path="/:ws" element={<p>The workspace</p>} />
          <Route path="/" element={<p>Home</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
};

describe("opening an invitation link while signed out", () => {
  beforeEach(() => { localStorage.clear(); cur.auth = { signIn: vi.fn(), signUp: vi.fn(), requestPasswordReset: vi.fn() }; });

  it("offers to create an account, says why, and remembers the invitation", () => {
    tree(`/invite/${TOKEN}`, <InviteSignIn />);
    expect(screen.getByRole("heading", { name: "Create your account" })).toBeInTheDocument();
    expect(screen.getByText(/You've been invited to a BLOOM workspace/)).toBeInTheDocument();
    expect(screen.getByText(/with the email address the invitation was sent to/)).toBeInTheDocument();
    expect(pendingInvite()).toBe(TOKEN);
  });

  it("still lets an existing user switch to signing in", async () => {
    tree(`/invite/${TOKEN}`, <InviteSignIn />);
    await userEvent.click(screen.getByRole("button", { name: "Have an account? Sign in" }));
    expect(screen.getByRole("heading", { name: "Sign in" })).toBeInTheDocument();
    expect(pendingInvite()).toBe(TOKEN);
  });

  it("remembers nothing for an address that isn't a real invitation", () => {
    tree("/invite/not-a-real-token", <InviteSignIn />);
    expect(pendingInvite()).toBeNull();
  });
});

describe("opening an invitation link while signed in", () => {
  const rpcCalls: { fn: string; args: Record<string, unknown> }[] = [];
  let previewAnswer: () => unknown;
  let acceptAnswer: () => unknown;
  const preview = (over: Partial<InvitePreview> = {}): InvitePreview => ({ workspace_name: "Acme", role: "viewer", invited_by: "owner@acme.co", invited_email: "bo@x.co", matches_you: true, already_member: false, ...over });
  const calls = (fn: string) => rpcCalls.filter((c) => c.fn === fn);
  const signOut = vi.fn(async () => {});

  beforeEach(() => {
    localStorage.clear(); signOut.mockClear(); rpcCalls.length = 0;
    cur.auth = { email: "bo@x.co", signOut };
    previewAnswer = () => preview();
    acceptAnswer = () => workspace({ id: WS, role: "viewer" });
    setRpc(async (fn, args) => {
      rpcCalls.push({ fn, args });
      if (fn === "api_invite_preview") return previewAnswer();
      if (fn === "api_accept_invite") return acceptAnswer();
      return null;
    });
  });
  afterEach(() => setRpc(null));

  it("asks the database what the link is for, once, with the token from the address", async () => {
    tree(`/invite/${TOKEN}`, <AcceptInvite />);
    expect(await screen.findByRole("heading", { name: "Join Acme" })).toBeInTheDocument();
    expect(calls("api_invite_preview")).toEqual([{ fn: "api_invite_preview", args: { p_token: TOKEN } }]);
    expect(calls("api_accept_invite")).toHaveLength(0); // looking is not joining
  });

  it("says who invited you and as what, and what that role can do", async () => {
    tree(`/invite/${TOKEN}`, <AcceptInvite />);
    await screen.findByRole("heading", { name: "Join Acme" });
    expect(screen.getByText(/invited you/)).toHaveTextContent("owner@acme.co invited you as Viewer.");
    expect(screen.getByText(/^Viewer: Sees everything except banking/)).toBeInTheDocument();
  });

  it("copes with an invitation that doesn't say who sent it", async () => {
    previewAnswer = () => preview({ invited_by: null, role: "admin" });
    tree(`/invite/${TOKEN}`, <AcceptInvite />);
    await screen.findByRole("heading", { name: "Join Acme" });
    expect(screen.getByText(/You've been invited/)).toHaveTextContent("You've been invited as Admin.");
  });

  it("joins, forgets the remembered link, and opens the workspace", async () => {
    rememberInvite(TOKEN);
    tree(`/invite/${TOKEN}`, <AcceptInvite />);
    await userEvent.click(await screen.findByRole("button", { name: "Join workspace" }));
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent(`/${WS}`));
    expect(screen.getByText("The workspace")).toBeInTheDocument();
    expect(calls("api_accept_invite")).toEqual([{ fn: "api_accept_invite", args: { p_token: TOKEN } }]);
    expect(pendingInvite()).toBeNull();
  });

  it("stays put and shows the reason when joining is refused", async () => {
    acceptAnswer = () => { throw new ApiError(403, "This invitation was sent to a different email address."); };
    rememberInvite(TOKEN);
    tree(`/invite/${TOKEN}`, <AcceptInvite />);
    await userEvent.click(await screen.findByRole("button", { name: "Join workspace" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("This invitation was sent to a different email address.");
    expect(screen.getByTestId("where")).toHaveTextContent(`/invite/${TOKEN}`);
    expect(pendingInvite()).toBe(TOKEN); // can try again
  });

  it("lets someone who is already in the workspace just open it", async () => {
    previewAnswer = () => preview({ already_member: true });
    tree(`/invite/${TOKEN}`, <AcceptInvite />);
    expect(await screen.findByRole("heading", { name: "Open Acme" })).toBeInTheDocument();
    expect(screen.getByText(/invited you/)).toHaveTextContent("owner@acme.co invited you, and you're already in this workspace.");
    expect(screen.queryByText(/^Viewer: Sees everything/)).toBeNull(); // no role is being given
    await userEvent.click(screen.getByRole("button", { name: "Open workspace" }));
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent(`/${WS}`));
  });

  it("tells you when you're signed in as someone else, and offers to sign out instead of joining", async () => {
    previewAnswer = () => preview({ matches_you: false, invited_email: "alice@x.co" });
    tree(`/invite/${TOKEN}`, <AcceptInvite />);
    expect(await screen.findByRole("heading", { name: "Wrong account" })).toBeInTheDocument();
    expect(screen.getByText(/^This invitation to/)).toHaveTextContent("This invitation to Acme was sent to alice@x.co, but you're signed in as bo@x.co.");
    expect(screen.queryByRole("button", { name: "Join workspace" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(calls("api_accept_invite")).toHaveLength(0);
  });

  it("'Not now' goes back to the app and forgets the link", async () => {
    rememberInvite(TOKEN);
    tree(`/invite/${TOKEN}`, <AcceptInvite />);
    await userEvent.click(await screen.findByRole("button", { name: "Not now" }));
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent(/^\/$/));
    expect(pendingInvite()).toBeNull();
    expect(calls("api_accept_invite")).toHaveLength(0);
  });

  it("explains a link that has expired or was cancelled, and doesn't keep it for later", async () => {
    previewAnswer = () => { throw new ApiError(404, "This invitation has expired or was cancelled."); };
    rememberInvite(TOKEN);
    tree(`/invite/${TOKEN}`, <AcceptInvite />);
    expect(await screen.findByRole("heading", { name: "This invitation can't be used" })).toBeInTheDocument();
    expect(screen.getByText("This invitation has expired or was cancelled.")).toBeInTheDocument();
    await waitFor(() => expect(pendingInvite()).toBeNull());
    await userEvent.click(screen.getByRole("button", { name: "Go to BLOOM" }));
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent(/^\/$/));
  });

  it("says the same for a link the database doesn't recognise", async () => {
    previewAnswer = () => null; // no row came back
    tree(`/invite/${TOKEN}`, <AcceptInvite />);
    expect(await screen.findByRole("heading", { name: "This invitation can't be used" })).toBeInTheDocument();
    expect(screen.getByText("It may have expired or been cancelled.")).toBeInTheDocument();
  });
});
