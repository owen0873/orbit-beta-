import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** A stand-in for the Supabase client that records what the app asks of it and lets a test push sign-in events. */
const sb = vi.hoisted(() => {
  type Listener = (event: string, session: { user: { email: string } } | null) => void;
  const state = { listeners: [] as Listener[], session: null as null | { user: { email: string } } };
  const auth = {
    getSession: vi.fn(async () => ({ data: { session: state.session } })),
    onAuthStateChange: vi.fn((cb: Listener) => { state.listeners.push(cb); return { data: { subscription: { unsubscribe: vi.fn() } } }; }),
    signInWithPassword: vi.fn(async (_: unknown): Promise<{ error: { message: string } | null }> => ({ error: null })),
    signUp: vi.fn(async (_: unknown): Promise<{ error: { message: string } | null; data: { session: unknown } }> => ({ error: null, data: { session: null } })),
    signOut: vi.fn(async () => ({ error: null })),
    resetPasswordForEmail: vi.fn(async (_e: string, _o?: unknown): Promise<{ error: { message: string } | null }> => ({ error: null })),
    updateUser: vi.fn(async (_: unknown): Promise<{ error: { message: string } | null }> => ({ error: null })),
  };
  return { auth, state };
});
vi.mock("../src/auth/supabase", () => ({ supabaseConfigured: true, supabase: { auth: sb.auth } }));

/** A fresh copy of the provider, so what it notices when the page first opens can be tested. */
async function load() {
  vi.resetModules();
  const [{ AuthProvider, useAuth, TERMS_VERSION }, rq] = await Promise.all([import("../src/auth/AuthProvider"), import("@tanstack/react-query")]);
  let api!: ReturnType<typeof useAuth>;
  function Probe() {
    api = useAuth();
    return <output data-testid="probe">{`${api.status}|${api.email ?? "-"}|${api.recovering ? "recovering" : "normal"}`}</output>;
  }
  const qc = new rq.QueryClient();
  const clear = vi.spyOn(qc, "clear");
  render(<rq.QueryClientProvider client={qc}><AuthProvider><Probe /></AuthProvider></rq.QueryClientProvider>);
  return { get api() { return api; }, TERMS_VERSION, clear, emit: (event: string, session: { user: { email: string } } | null) => act(() => { for (const l of sb.state.listeners) l(event, session); }) };
}
const probe = () => screen.getByTestId("probe").textContent;

beforeEach(() => {
  sb.state.listeners.length = 0; sb.state.session = null;
  for (const f of Object.values(sb.auth)) f.mockClear();
  window.history.replaceState(null, "", "/");
});
afterEach(() => { window.history.replaceState(null, "", "/"); vi.restoreAllMocks(); });

describe("the session", () => {
  it("starts as loading, then signed out when there is no session", async () => {
    await load();
    await waitFor(() => expect(probe()).toBe("signed-out|-|normal"));
  });

  it("is signed in with the person's email when a session is found", async () => {
    sb.state.session = { user: { email: "ada@x.co" } };
    await load();
    await waitFor(() => expect(probe()).toBe("signed-in|ada@x.co|normal"));
  });

  it("follows sign-in and sign-out, and drops everything it had fetched when signed out", async () => {
    const t = await load();
    await waitFor(() => expect(probe()).toBe("signed-out|-|normal"));
    await t.emit("SIGNED_IN", { user: { email: "ada@x.co" } });
    expect(probe()).toBe("signed-in|ada@x.co|normal");
    expect(t.clear).not.toHaveBeenCalled();
    await t.emit("SIGNED_OUT", null);
    expect(probe()).toBe("signed-out|-|normal");
    expect(t.clear).toHaveBeenCalled(); // the next person on this browser must not see the last one's data
  });
});

describe("arriving from a password-reset email", () => {
  it("notices the recovery marker in the address hash, before anything is signed in", async () => {
    window.history.replaceState(null, "", "/#access_token=abc&refresh_token=def&type=recovery");
    await load();
    expect(probe()).toBe("loading|-|recovering");
  });

  it("notices it in the query string too", async () => {
    window.history.replaceState(null, "", "/?type=recovery&code=abc");
    await load();
    expect(probe()).toContain("|recovering");
  });

  it("ignores look-alikes", async () => {
    window.history.replaceState(null, "", "/?subtype=recovery#x=type%3Drecovery");
    await load();
    expect(probe()).toContain("|normal");
  });

  it("also switches on when Supabase announces a password recovery", async () => {
    const t = await load();
    await waitFor(() => expect(probe()).toBe("signed-out|-|normal"));
    await t.emit("PASSWORD_RECOVERY", { user: { email: "ada@x.co" } });
    expect(probe()).toBe("signed-in|ada@x.co|recovering");
  });

  it("finishRecovery lets the person into the app, and signing out ends it too", async () => {
    const t = await load();
    await t.emit("PASSWORD_RECOVERY", { user: { email: "ada@x.co" } });
    expect(probe()).toContain("|recovering");
    act(() => t.api.finishRecovery());
    expect(probe()).toBe("signed-in|ada@x.co|normal");
    await t.emit("PASSWORD_RECOVERY", { user: { email: "ada@x.co" } });
    await t.emit("SIGNED_OUT", null);
    expect(probe()).toBe("signed-out|-|normal");
  });
});

describe("what the app asks Supabase to do", () => {
  it("signs in with the email and password", async () => {
    const t = await load();
    expect(await t.api.signIn("ada@x.co", "pw12345678")).toBeNull();
    expect(sb.auth.signInWithPassword).toHaveBeenCalledWith({ email: "ada@x.co", password: "pw12345678" });
    sb.auth.signInWithPassword.mockResolvedValueOnce({ error: { message: "Invalid login credentials" } });
    expect(await t.api.signIn("ada@x.co", "wrong")).toBe("Invalid login credentials");
  });

  it("records when, and to which version of the terms, someone agreed at sign-up", async () => {
    const t = await load();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-07T19:45:00Z"));
    try {
      await t.api.signUp("new@x.co", "pw12345678", true);
    } finally { vi.useRealTimers(); }
    expect(sb.auth.signUp).toHaveBeenCalledWith({ email: "new@x.co", password: "pw12345678", options: { data: { accepted_terms_at: "2026-12-07T19:45:00.000Z", accepted_terms_version: t.TERMS_VERSION } } });
    expect(t.TERMS_VERSION).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("records nothing about terms when none were agreed to", async () => {
    const t = await load();
    await t.api.signUp("new@x.co", "pw12345678");
    expect(sb.auth.signUp).toHaveBeenCalledWith({ email: "new@x.co", password: "pw12345678", options: undefined });
  });

  it("tells a new person to check their email unless they are signed in straight away", async () => {
    const t = await load();
    expect(await t.api.signUp("a@x.co", "pw12345678", true)).toBe("Check your email to confirm your account, then sign in.");
    sb.auth.signUp.mockResolvedValueOnce({ error: null, data: { session: { user: { email: "a@x.co" } } } });
    expect(await t.api.signUp("a@x.co", "pw12345678", true)).toBeNull();
    sb.auth.signUp.mockResolvedValueOnce({ error: { message: "User already registered" }, data: { session: null } });
    expect(await t.api.signUp("a@x.co", "pw12345678", true)).toBe("User already registered");
  });

  it("asks for a reset email that brings the person back to /reset-password on this site", async () => {
    const t = await load();
    expect(await t.api.requestPasswordReset("ada@x.co")).toBeNull();
    expect(sb.auth.resetPasswordForEmail).toHaveBeenCalledWith("ada@x.co", { redirectTo: `${window.location.origin}/reset-password` });
    sb.auth.resetPasswordForEmail.mockResolvedValueOnce({ error: { message: "Email rate limit exceeded" } });
    expect(await t.api.requestPasswordReset("ada@x.co")).toBe("Email rate limit exceeded");
  });

  it("changes the password for whoever is signed in", async () => {
    const t = await load();
    expect(await t.api.setPassword("new password 1")).toBeNull();
    expect(sb.auth.updateUser).toHaveBeenCalledWith({ password: "new password 1" });
    sb.auth.updateUser.mockResolvedValueOnce({ error: { message: "New password should be different from the old password." } });
    expect(await t.api.setPassword("same")).toBe("New password should be different from the old password.");
  });

  it("signs out, and forgets what was fetched", async () => {
    const t = await load();
    await act(async () => { await t.api.signOut(); });
    expect(sb.auth.signOut).toHaveBeenCalled();
    expect(t.clear).toHaveBeenCalled();
  });

  it("can be used only inside the provider", async () => {
    vi.resetModules();
    const { useAuth } = await import("../src/auth/AuthProvider");
    const Bare = () => { useAuth(); return null; };
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => render(<Bare />)).toThrow("useAuth outside AuthProvider");
    quiet.mockRestore();
  });
});
