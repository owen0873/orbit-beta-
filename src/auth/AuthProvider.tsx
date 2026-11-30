import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { configureApi } from "../api/client";
import { devToken, supabase } from "./supabase";

interface AuthState {
  status: "loading" | "signed-in" | "signed-out";
  email: string | null;
  isDevToken: boolean;
  signIn(email: string, password: string): Promise<string | null>;
  signUp(email: string, password: string): Promise<string | null>;
  signOut(): Promise<void>;
}
const Ctx = createContext<AuthState | null>(null);

function emailFromJwt(t: string): string | null {
  try { return JSON.parse(atob(t.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).email ?? null; } catch { return null; }
}

// Configured at import time (not in an effect): child components fire their first requests before a parent's effect would run.
configureApi({
  getToken: async () => (devToken ? devToken : (await supabase?.auth.getSession())?.data.session?.access_token ?? null),
  onUnauthorized: () => { if (!devToken) void supabase?.auth.signOut(); },
});

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [status, setStatus] = useState<AuthState["status"]>(devToken ? "signed-in" : "loading");
  const [email, setEmail] = useState<string | null>(devToken ? emailFromJwt(devToken) : null);

  useEffect(() => {
    if (devToken) return;
    if (!supabase) { setStatus("signed-out"); return; }
    supabase.auth.getSession().then(({ data }) => { setEmail(data.session?.user.email ?? null); setStatus(data.session ? "signed-in" : "signed-out"); });
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) => {
      setEmail(s?.user.email ?? null);
      setStatus(s ? "signed-in" : "signed-out");
      if (!s) qc.clear();
    });
    return () => sub.subscription.unsubscribe();
  }, [qc]);

  const signIn = useCallback(async (e: string, p: string) => (await supabase?.auth.signInWithPassword({ email: e, password: p }))?.error?.message ?? null, []);
  const signUp = useCallback(async (e: string, p: string) => {
    const r = await supabase?.auth.signUp({ email: e, password: p });
    return r?.error?.message ?? (r?.data.session ? null : "Check your email to confirm your account, then sign in.");
  }, []);
  const signOut = useCallback(async () => { await supabase?.auth.signOut(); qc.clear(); }, [qc]);

  const value = useMemo(() => ({ status, email, isDevToken: !!devToken, signIn, signUp, signOut }), [status, email, signIn, signUp, signOut]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useAuth outside AuthProvider");
  return v;
}
