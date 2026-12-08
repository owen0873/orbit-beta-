import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { configureApi } from "../api/client";
import { supabase } from "./supabase";

interface AuthState {
  status: "loading" | "signed-in" | "signed-out";
  email: string | null;
  /** The person came from a password-reset email: they are signed in only to choose a new password. */
  recovering: boolean;
  signIn(email: string, password: string): Promise<string | null>;
  /** `acceptedTerms` is stored on the account as the date they agreed, so there is a record of it. */
  signUp(email: string, password: string, acceptedTerms?: boolean): Promise<string | null>;
  signOut(): Promise<void>;
  /** Emails a reset link. Resolves to an error message, or null when it was sent (it says the same whether or not the address has an account). */
  requestPasswordReset(email: string): Promise<string | null>;
  /** Sets a new password for the signed-in person. Resolves to an error message, or null. */
  setPassword(password: string): Promise<string | null>;
  /** Done choosing a new password: carry on into the app. */
  finishRecovery(): void;
}
const Ctx = createContext<AuthState | null>(null);

/** Bump when the Terms or Privacy Policy change in a way people should agree to again. */
export const TERMS_VERSION = "2026-12-07"; // the effective date of the newest of the Terms and the Privacy Policy

// Configured at import time (not in an effect): child components fire their first requests before a parent's effect would run.
configureApi({ onUnauthorized: () => { void supabase?.auth.signOut(); } });

// A reset email opens the app with `type=recovery` in the address. Supabase removes that from the address as soon as it
// has read it, so it has to be noticed now, before anything else runs.
const openedFromResetLink = typeof window !== "undefined" && /[#&?]type=recovery(&|$)/.test(`${window.location.hash}&${window.location.search}`);

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [status, setStatus] = useState<AuthState["status"]>("loading");
  const [email, setEmail] = useState<string | null>(null);
  const [recovering, setRecovering] = useState(openedFromResetLink);

  useEffect(() => {
    if (!supabase) { setStatus("signed-out"); return; }
    supabase.auth.getSession().then(({ data }) => { setEmail(data.session?.user.email ?? null); setStatus(data.session ? "signed-in" : "signed-out"); });
    const { data: sub } = supabase.auth.onAuthStateChange((event, s) => {
      setEmail(s?.user.email ?? null);
      setStatus(s ? "signed-in" : "signed-out");
      if (event === "PASSWORD_RECOVERY") setRecovering(true);
      if (!s) { setRecovering(false); qc.clear(); }
    });
    return () => sub.subscription.unsubscribe();
  }, [qc]);

  const signIn = useCallback(async (e: string, p: string) => (await supabase?.auth.signInWithPassword({ email: e, password: p }))?.error?.message ?? null, []);
  const signUp = useCallback(async (e: string, p: string, acceptedTerms = false) => {
    const r = await supabase?.auth.signUp({
      email: e, password: p,
      options: acceptedTerms ? { data: { accepted_terms_at: new Date().toISOString(), accepted_terms_version: TERMS_VERSION } } : undefined,
    });
    return r?.error?.message ?? (r?.data.session ? null : "Check your email to confirm your account, then sign in.");
  }, []);
  const signOut = useCallback(async () => { await supabase?.auth.signOut(); qc.clear(); }, [qc]);
  const requestPasswordReset = useCallback(async (e: string) => {
    const r = await supabase?.auth.resetPasswordForEmail(e, { redirectTo: `${window.location.origin}/reset-password` });
    return r?.error?.message ?? null;
  }, []);
  const setPassword = useCallback(async (p: string) => (await supabase?.auth.updateUser({ password: p }))?.error?.message ?? null, []);
  const finishRecovery = useCallback(() => setRecovering(false), []);

  const value = useMemo(
    () => ({ status, email, recovering, signIn, signUp, signOut, requestPasswordReset, setPassword, finishRecovery }),
    [status, email, recovering, signIn, signUp, signOut, requestPasswordReset, setPassword, finishRecovery],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useAuth outside AuthProvider");
  return v;
}
