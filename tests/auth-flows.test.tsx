import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App";
import { setRpc } from "../src/api/client";
import { Login } from "../src/auth/Login";
import { MIN_PASSWORD, passwordProblem, ResetPassword } from "../src/auth/ResetPassword";
import { rememberInvite, pendingInvite } from "../src/features/settings/pendingInvite";

const cfg = vi.hoisted(() => ({ configured: true, auth: null as any }));
vi.mock("../src/auth/AuthProvider", () => ({ useAuth: () => cfg.auth }));
vi.mock("../src/auth/supabase", () => ({
  get supabaseConfigured() { return cfg.configured; },
  supabase: { auth: { getSession: async () => ({ data: { session: { access_token: "tok" } } }) } },
}));
vi.mock("../src/marketing/GlassScene", () => ({ default: () => null })); // the 3D backdrop needs WebGL
vi.mock("../src/workspace/WorkspaceContext", async () => {
  const { createElement: h } = await import("react");
  return { WorkspaceGate: () => h("p", null, "[workspace]"), WorkspaceRedirect: () => h("p", null, "[redirect to a workspace]") };
});

const TOKEN = "fedcba9876543210".repeat(4);
const fns = () => ({
  signIn: vi.fn(async (_e: string, _p: string): Promise<string | null> => null),
  signUp: vi.fn(async (_e: string, _p: string, _t?: boolean): Promise<string | null> => null),
  requestPasswordReset: vi.fn(async (_e: string): Promise<string | null> => null),
  setPassword: vi.fn(async (_p: string): Promise<string | null> => null),
  finishRecovery: vi.fn(),
  signOut: vi.fn(async () => {}),
});
const signedOut = () => ({ status: "signed-out", email: null, recovering: false, ...fns() });
const wrap = (ui: React.ReactNode, path = "/") => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><MemoryRouter initialEntries={[path]}>{ui}</MemoryRouter></QueryClientProvider>);
};
const type = async (label: string, text: string) => userEvent.type(screen.getByLabelText(label), text);

beforeEach(() => { localStorage.clear(); cfg.configured = true; cfg.auth = signedOut(); });
afterEach(() => { setRpc(null); vi.restoreAllMocks(); });

describe("passwordProblem", () => {
  it("wants at least eight characters, then a matching confirmation", () => {
    expect(MIN_PASSWORD).toBe(8);
    expect(passwordProblem("short", "short")).toBe("Use at least 8 characters.");
    expect(passwordProblem("", "")).toBe("Use at least 8 characters.");
    expect(passwordProblem("1234567", "1234567")).toBe("Use at least 8 characters.");
    expect(passwordProblem("12345678", "12345679")).toBe("The two passwords don't match.");
    expect(passwordProblem("12345678", "12345678")).toBeNull();
    expect(passwordProblem("a longer pass phrase", "a longer pass phrase")).toBeNull();
  });
});

describe("Login", () => {
  it("signs in with what was typed, and shows what went wrong", async () => {
    cfg.auth.signIn.mockResolvedValueOnce("Invalid login credentials");
    wrap(<Login />);
    expect(screen.getByRole("heading", { name: "Sign in" })).toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).toBeNull(); // nothing to agree to when signing in
    await type("Email", "ada@x.co"); await type("Password", "hunter2hunter2");
    await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Invalid login credentials");
    expect(cfg.auth.signIn).toHaveBeenCalledWith("ada@x.co", "hunter2hunter2");
  });

  it("won't create an account until the terms are agreed, and records that they were", async () => {
    wrap(<Login initialMode="up" />);
    expect(screen.getByRole("heading", { name: "Create your account" })).toBeInTheDocument();
    await type("Email", "new@x.co"); await type("Password", "long enough pw");
    await userEvent.click(screen.getByRole("button", { name: "Sign up" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Please agree to the Terms of Service and Privacy Policy to create an account.");
    expect(cfg.auth.signUp).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("checkbox"));
    await userEvent.click(screen.getByRole("button", { name: "Sign up" }));
    await waitFor(() => expect(cfg.auth.signUp).toHaveBeenCalledWith("new@x.co", "long enough pw", true));
  });

  it("links to both legal pages in a new tab, so the form isn't lost", () => {
    wrap(<Login initialMode="up" />);
    const terms = screen.getByRole("link", { name: "Terms of Service" });
    const privacy = screen.getByRole("link", { name: "Privacy Policy" });
    expect(terms).toHaveAttribute("href", "/terms.html");
    expect(privacy).toHaveAttribute("href", "/privacy.html");
    for (const a of [terms, privacy]) { expect(a).toHaveAttribute("target", "_blank"); expect(a.getAttribute("rel")).toContain("noopener"); }
  });

  it("treats 'check your email' as good news, not an error", async () => {
    cfg.auth.signUp.mockResolvedValueOnce("Check your email to confirm your account, then sign in.");
    wrap(<Login initialMode="up" />);
    await type("Email", "new@x.co"); await type("Password", "long enough pw");
    await userEvent.click(screen.getByRole("checkbox"));
    await userEvent.click(screen.getByRole("button", { name: "Sign up" }));
    const note = await screen.findByText("Check your email to confirm your account, then sign in.");
    expect(note).toHaveAttribute("role", "status");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows the reason a sign-up was refused", async () => {
    cfg.auth.signUp.mockResolvedValueOnce("User already registered");
    wrap(<Login initialMode="up" />);
    await type("Email", "new@x.co"); await type("Password", "long enough pw");
    await userEvent.click(screen.getByRole("checkbox"));
    await userEvent.click(screen.getByRole("button", { name: "Sign up" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("User already registered");
  });

  it("sends a reset link for a typed address, trimmed, and gives the same answer whatever the address", async () => {
    wrap(<Login />);
    await userEvent.click(screen.getByRole("button", { name: "Forgot your password?" }));
    expect(screen.getByRole("heading", { name: "Reset your password" })).toBeInTheDocument();
    expect(screen.queryByLabelText("Password")).toBeNull(); // no password in this mode
    await type("Email", "  ada@x.co ");
    await userEvent.click(screen.getByRole("button", { name: "Send reset link" }));
    const note = await screen.findByText(/If that address has a BLOOM account, a reset link is on its way/);
    expect(note).toHaveAttribute("role", "status");
    expect(cfg.auth.requestPasswordReset).toHaveBeenCalledWith("ada@x.co");
    expect(cfg.auth.signIn).not.toHaveBeenCalled();
  });

  it("shows the reason a reset couldn't be sent, and can go back to sign in", async () => {
    cfg.auth.requestPasswordReset.mockResolvedValueOnce("Email rate limit exceeded");
    wrap(<Login initialMode="forgot" />);
    await type("Email", "ada@x.co");
    await userEvent.click(screen.getByRole("button", { name: "Send reset link" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Email rate limit exceeded");
    await userEvent.click(screen.getByRole("button", { name: "Back to sign in" }));
    expect(screen.getByRole("heading", { name: "Sign in" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull(); // the old message goes with the old mode
  });

  it("shows a notice above the form when it is given one", () => {
    wrap(<Login initialMode="forgot" notice="That reset link has expired or was already used." />);
    expect(screen.getByText("That reset link has expired or was already used.")).toBeInTheDocument();
  });

  it("says so, and won't submit, when sign-in isn't configured", () => {
    cfg.configured = false;
    wrap(<Login />);
    expect(screen.getByText(/Sign-in isn't configured/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign in" })).toBeDisabled();
  });
});

describe("ResetPassword (opened from the email)", () => {
  beforeEach(() => { cfg.auth = { ...signedOut(), status: "signed-in", email: "ada@x.co", recovering: true }; });

  it("says whose password it is", () => {
    wrap(<ResetPassword />);
    expect(screen.getByRole("heading", { name: "Choose a new password" })).toBeInTheDocument();
    expect(screen.getByText("ada@x.co")).toBeInTheDocument();
  });

  it("checks the two boxes match before saving anything", async () => {
    wrap(<ResetPassword />);
    await type("New password", "long enough 1"); await type("Confirm new password", "long enough 2");
    await userEvent.click(screen.getByRole("button", { name: "Save password" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("The two passwords don't match.");
    expect(cfg.auth.setPassword).not.toHaveBeenCalled();
    expect(cfg.auth.finishRecovery).not.toHaveBeenCalled();
  });

  it("saves the new password and carries on into the app", async () => {
    wrap(<ResetPassword />);
    await type("New password", "long enough 1"); await type("Confirm new password", "long enough 1");
    await userEvent.click(screen.getByRole("button", { name: "Save password" }));
    await waitFor(() => expect(cfg.auth.finishRecovery).toHaveBeenCalledTimes(1));
    expect(cfg.auth.setPassword).toHaveBeenCalledWith("long enough 1");
  });

  it("stays on the page and shows the reason if the service refuses", async () => {
    cfg.auth.setPassword.mockResolvedValueOnce("Auth session missing!");
    wrap(<ResetPassword />);
    await type("New password", "long enough 1"); await type("Confirm new password", "long enough 1");
    await userEvent.click(screen.getByRole("button", { name: "Save password" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Auth session missing!");
    expect(cfg.auth.finishRecovery).not.toHaveBeenCalled();
  });

  it("'Not now' leaves without changing anything", async () => {
    wrap(<ResetPassword />);
    await userEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(cfg.auth.finishRecovery).toHaveBeenCalledTimes(1);
    expect(cfg.auth.setPassword).not.toHaveBeenCalled();
  });
});

describe("which screen the app shows", () => {
  it("shows a spinner and nothing else while it finds out who you are", () => {
    cfg.auth = { ...signedOut(), status: "loading" };
    wrap(<App />, "/invite/" + TOKEN);
    expect(screen.queryByRole("heading")).toBeNull();
    expect(pendingInvite()).toBeNull();
  });

  it("an invitation link opened while signed out leads to sign-up and is remembered", () => {
    wrap(<App />, `/invite/${TOKEN}`);
    expect(screen.getByRole("heading", { name: "Create your account" })).toBeInTheDocument();
    expect(screen.getByText(/You've been invited to a BLOOM workspace/)).toBeInTheDocument();
    expect(pendingInvite()).toBe(TOKEN);
  });

  it("a reset link that no longer works (no session) says so and offers a new one", () => {
    wrap(<App />, "/reset-password");
    expect(screen.getByRole("heading", { name: "Reset your password" })).toBeInTheDocument();
    expect(screen.getByText(/That reset link has expired or was already used/)).toBeInTheDocument();
  });

  it("someone who came from a reset email must choose a password before anything else", () => {
    cfg.auth = { ...signedOut(), status: "signed-in", email: "ada@x.co", recovering: true };
    wrap(<App />, "/some-workspace/overview");
    expect(screen.getByRole("heading", { name: "Choose a new password" })).toBeInTheDocument();
    expect(screen.queryByText("[workspace]")).toBeNull();
  });

  it("once signed in, the reset address just goes to the app", () => {
    cfg.auth = { ...signedOut(), status: "signed-in", email: "ada@x.co" };
    wrap(<App />, "/reset-password");
    expect(screen.getByText("[redirect to a workspace]")).toBeInTheDocument();
  });

  it("signing in with an invitation waiting goes to that invitation, not to a workspace", async () => {
    cfg.auth = { ...signedOut(), status: "signed-in", email: "bo@x.co" };
    const asked: unknown[] = [];
    setRpc(async (fn, args) => {
      if (fn === "api_invite_preview") { asked.push(args.p_token); return { workspace_name: "Acme", role: "member", invited_by: "owner@acme.co", invited_email: "bo@x.co", matches_you: true, already_member: false }; }
      return null;
    });
    rememberInvite(TOKEN);
    wrap(<App />, "/");
    expect(await screen.findByRole("heading", { name: "Join Acme" })).toBeInTheDocument();
    expect(asked).toEqual([TOKEN]);
    expect(screen.queryByText("[redirect to a workspace]")).toBeNull();
  });

  it("with nothing waiting, signing in goes to a workspace", () => {
    cfg.auth = { ...signedOut(), status: "signed-in", email: "bo@x.co" };
    wrap(<App />, "/");
    expect(screen.getByText("[redirect to a workspace]")).toBeInTheDocument();
  });
});
