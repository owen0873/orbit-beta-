import { lazy, Suspense, useState } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "./AuthProvider";
import { supabaseConfigured } from "./supabase";
import { Banner, Button, Field } from "../components/ui";
import { BrandMark } from "../components/BrandMark";
import { ThemeToggle, usePublicTheme } from "../marketing/theme";

const GlassScene = lazy(() => import("../marketing/GlassScene"));

export function Login({ initialMode = "in" }: { initialMode?: "in" | "up" }) {
  const theme = usePublicTheme();
  const { signIn, signUp } = useAuth();
  const [mode, setMode] = useState<"in" | "up">(initialMode);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setMsg(null);
    setMsg(await (mode === "in" ? signIn(email, password) : signUp(email, password)));
    setBusy(false);
  }

  return (
    <div className="login glow" data-theme={theme}>
      <Suspense fallback={null}><GlassScene kind="ring" className="m-canvas" /></Suspense>
      <form className="card login-card" onSubmit={submit}>
        <Link to="/" className="brand" style={{ padding: 0 }}><BrandMark />BLOOM</Link>
        <ThemeToggle className="login-theme" />
        <div><h2>{mode === "in" ? "Sign in" : "Create your account"}</h2><p className="muted">One workspace for your revenue, customers and engineering.</p></div>
        {!supabaseConfigured && (
          <Banner kind="bad">Sign-in isn't configured. Set <code>VITE_SUPABASE_URL</code> and <code>VITE_SUPABASE_ANON_KEY</code> in <code>.env.local</code> (or in Vercel → Environment Variables).</Banner>
        )}
        <Field label="Email">{(id) => <input id={id} className="input" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />}</Field>
        <Field label="Password">{(id) => <input id={id} className="input" type="password" autoComplete={mode === "in" ? "current-password" : "new-password"} required minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} />}</Field>
        {msg && <p className={msg.startsWith("Check your email") ? "muted" : "neg"} role="alert">{msg}</p>}
        <Button variant="primary" type="submit" loading={busy} disabled={!supabaseConfigured}>{mode === "in" ? "Sign in" : "Sign up"}</Button>
        <button type="button" className="btn ghost sm" onClick={() => { setMode(mode === "in" ? "up" : "in"); setMsg(null); }}>
          {mode === "in" ? "No account? Sign up" : "Have an account? Sign in"}
        </button>
      </form>
    </div>
  );
}
