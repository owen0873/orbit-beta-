import { lazy, Suspense, useState } from "react";
import { useAuth } from "./AuthProvider";
import { Button, Field } from "../components/ui";
import { BrandMark } from "../components/BrandMark";
import { ThemeToggle, usePublicTheme } from "../marketing/theme";

const GlassScene = lazy(() => import("../marketing/GlassScene"));

export const MIN_PASSWORD = 8;

/** What is wrong with a new password, or null when it is fine. Shared with Settings → Account. */
export function passwordProblem(password: string, confirm: string): string | null {
  if (password.length < MIN_PASSWORD) return `Use at least ${MIN_PASSWORD} characters.`;
  if (password !== confirm) return "The two passwords don't match.";
  return null;
}

/** Shown when someone opens the link in a password-reset email: they are signed in just long enough to choose a new password. */
export function ResetPassword() {
  const theme = usePublicTheme();
  const { email, setPassword, finishRecovery } = useAuth();
  const [password, setPw] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const problem = passwordProblem(password, confirm);
    if (problem) { setError(problem); return; }
    setBusy(true); setError(null);
    const err = await setPassword(password);
    setBusy(false);
    if (err) setError(err); else finishRecovery();
  }

  return (
    <div className="login glow" data-theme={theme}>
      <Suspense fallback={null}><GlassScene kind="ring" className="m-canvas" /></Suspense>
      <form className="card login-card" onSubmit={submit}>
        <div className="brand" style={{ padding: 0 }}><BrandMark />BLOOM</div>
        <ThemeToggle className="login-theme" />
        <div><h2>Choose a new password</h2><p className="muted">{email ? <>For <b>{email}</b>. </> : null}You'll stay signed in once it's saved.</p></div>
        <Field label="New password" hint={`At least ${MIN_PASSWORD} characters.`}>{(id) => <input id={id} className="input" type="password" autoComplete="new-password" required minLength={MIN_PASSWORD} value={password} onChange={(e) => setPw(e.target.value)} autoFocus />}</Field>
        <Field label="Confirm new password">{(id) => <input id={id} className="input" type="password" autoComplete="new-password" required minLength={MIN_PASSWORD} value={confirm} onChange={(e) => setConfirm(e.target.value)} />}</Field>
        {error && <p className="neg" role="alert">{error}</p>}
        <Button variant="primary" type="submit" loading={busy}>Save password</Button>
        <button type="button" className="btn ghost sm" onClick={finishRecovery}>Not now</button>
      </form>
    </div>
  );
}
