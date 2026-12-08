import { lazy, Suspense, useState } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "./AuthProvider";
import { supabaseConfigured } from "./supabase";
import { Banner, Button, Field } from "../components/ui";
import { BrandMark } from "../components/BrandMark";
import { ThemeToggle, usePublicTheme } from "../marketing/theme";

const GlassScene = lazy(() => import("../marketing/GlassScene"));

export type LoginMode = "in" | "up" | "forgot";
type Note = { kind: "ok" | "bad"; text: string };

const TITLES: Record<LoginMode, string> = { in: "Sign in", up: "Create your account", forgot: "Reset your password" };
const LEADS: Record<LoginMode, string> = {
  in: "One workspace for your revenue, customers and engineering.",
  up: "One workspace for your revenue, customers and engineering.",
  forgot: "Enter your email and we'll send you a link to choose a new password.",
};

/** The legal pages are plain files outside the app, so these are ordinary links that open in a new tab (the form is not lost). */
export function LegalLinks() {
  return <><a href="/terms.html" target="_blank" rel="noopener noreferrer">Terms of Service</a> and <a href="/privacy.html" target="_blank" rel="noopener noreferrer">Privacy Policy</a></>;
}

export function Login({ initialMode = "in", notice }: { initialMode?: LoginMode; /** shown above the form, e.g. why you were sent here */ notice?: string }) {
  const theme = usePublicTheme();
  const { signIn, signUp, requestPasswordReset } = useAuth();
  const [mode, setMode] = useState<LoginMode>(initialMode);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note | null>(null);

  const go = (m: LoginMode) => { setMode(m); setNote(null); };

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (mode === "up" && !agreed) { setNote({ kind: "bad", text: "Please agree to the Terms of Service and Privacy Policy to create an account." }); return; }
    setBusy(true); setNote(null);
    if (mode === "forgot") {
      const err = await requestPasswordReset(email.trim());
      setNote(err ? { kind: "bad", text: err } : { kind: "ok", text: "If that address has a BLOOM account, a reset link is on its way. It can take a minute, so check your spam folder too." });
    } else {
      const msg = await (mode === "in" ? signIn(email, password) : signUp(email, password, agreed));
      if (msg) setNote({ kind: msg.startsWith("Check your email") ? "ok" : "bad", text: msg });
    }
    setBusy(false);
  }

  return (
    <div className="login glow" data-theme={theme}>
      <Suspense fallback={null}><GlassScene kind="ring" className="m-canvas" /></Suspense>
      <form className="card login-card" onSubmit={submit}>
        <Link to="/" className="brand" style={{ padding: 0 }}><BrandMark />BLOOM</Link>
        <ThemeToggle className="login-theme" />
        <div><h2>{TITLES[mode]}</h2><p className="muted">{LEADS[mode]}</p></div>
        {notice && <Banner kind="info">{notice}</Banner>}
        {!supabaseConfigured && (
          <Banner kind="bad">Sign-in isn't configured. Set <code>VITE_SUPABASE_URL</code> and <code>VITE_SUPABASE_ANON_KEY</code> in <code>.env.local</code> (or in Vercel → Environment Variables).</Banner>
        )}
        <Field label="Email">{(id) => <input id={id} className="input" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />}</Field>
        {mode !== "forgot" && (
          <Field label="Password">{(id) => <input id={id} className="input" type="password" autoComplete={mode === "in" ? "current-password" : "new-password"} required minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} />}</Field>
        )}
        {mode === "up" && (
          <label className="check" style={{ alignItems: "flex-start", fontSize: 13.5 }}>
            <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} style={{ marginTop: 3 }} />
            <span>I agree to the <LegalLinks />.</span>
          </label>
        )}
        {note && <p className={note.kind === "ok" ? "muted" : "neg"} role={note.kind === "ok" ? "status" : "alert"}>{note.text}</p>}
        <Button variant="primary" type="submit" loading={busy} disabled={!supabaseConfigured}>{mode === "in" ? "Sign in" : mode === "up" ? "Sign up" : "Send reset link"}</Button>
        {mode === "in" && <button type="button" className="btn ghost sm" onClick={() => go("forgot")}>Forgot your password?</button>}
        {mode === "forgot"
          ? <button type="button" className="btn ghost sm" onClick={() => go("in")}>Back to sign in</button>
          : <button type="button" className="btn ghost sm" onClick={() => go(mode === "in" ? "up" : "in")}>{mode === "in" ? "No account? Sign up" : "Have an account? Sign in"}</button>}
      </form>
    </div>
  );
}
