import { lazy, Suspense, useEffect } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useAuth } from "../../auth/AuthProvider";
import { Login } from "../../auth/Login";
import { useAcceptInvite, useInvitePreview } from "../../api/hooks";
import { Banner, Button, Spinner } from "../../components/ui";
import { BrandMark } from "../../components/BrandMark";
import { ThemeToggle, usePublicTheme } from "../../marketing/theme";
import { ROLE_HELP, ROLE_LABEL } from "./roles";
import { forgetInvite, rememberInvite } from "./pendingInvite";

const GlassScene = lazy(() => import("../../marketing/GlassScene"));

/** Opened from an invitation link while signed out: sign in or create an account, then the invitation is waiting. */
export function InviteSignIn() {
  const { token = "" } = useParams();
  useEffect(() => { rememberInvite(token); }, [token]);
  return <Login initialMode="up" notice="You've been invited to a BLOOM workspace. Create an account, or sign in, with the email address the invitation was sent to." />;
}

/** Opened from an invitation link while signed in: say what it is for, and join. */
export function AcceptInvite() {
  const { token = "" } = useParams();
  const nav = useNavigate();
  const theme = usePublicTheme();
  const { email, signOut } = useAuth();
  const preview = useInvitePreview(token);
  const accept = useAcceptInvite();
  const p = preview.data;

  // A link that doesn't work can't work later either.
  useEffect(() => { if (preview.isError) forgetInvite(); }, [preview.isError]);
  const leave = () => { forgetInvite(); nav("/", { replace: true }); };
  const join = () => accept.mutate(token, { onSuccess: (w) => { forgetInvite(); nav(`/${w.id}`, { replace: true }); } });

  return (
    <div className="login glow" data-theme={theme}>
      <Suspense fallback={null}><GlassScene kind="ring" className="m-canvas" /></Suspense>
      <div className="card login-card">
        <div className="brand" style={{ padding: 0 }}><BrandMark />BLOOM</div>
        <ThemeToggle className="login-theme" />
        {preview.isLoading ? (
          <div style={{ display: "grid", placeItems: "center", padding: 24 }}><Spinner /></div>
        ) : preview.isError || !p ? (
          <>
            <div><h2>This invitation can't be used</h2><p className="muted">{(preview.error as Error | null)?.message ?? "It may have expired or been cancelled."}</p></div>
            <Button variant="primary" onClick={leave}>Go to BLOOM</Button>
          </>
        ) : !p.matches_you ? (
          <>
            <div><h2>Wrong account</h2><p className="muted">This invitation to <b>{p.workspace_name}</b> was sent to <b>{p.invited_email}</b>, but you're signed in as <b>{email}</b>.</p></div>
            <Banner kind="info">Sign out, then sign in or create an account with the address the invitation was sent to.</Banner>
            <Button variant="primary" onClick={() => void signOut()}>Sign out</Button>
            <button type="button" className="btn ghost sm" onClick={leave}>Not now</button>
          </>
        ) : (
          <>
            <div>
              <h2>{p.already_member ? `Open ${p.workspace_name}` : `Join ${p.workspace_name}`}</h2>
              <p className="muted">
                {p.invited_by ? <><b>{p.invited_by}</b> invited you</> : "You've been invited"}
                {p.already_member ? ", and you're already in this workspace." : <> as <b>{ROLE_LABEL[p.role]}</b>.</>}
              </p>
            </div>
            {!p.already_member && <p className="faint" style={{ fontSize: 13 }}>{ROLE_LABEL[p.role]}: {ROLE_HELP[p.role]}</p>}
            {accept.isError && <p className="neg" role="alert">{(accept.error as Error).message}</p>}
            <Button variant="primary" loading={accept.isPending} onClick={join}>{p.already_member ? "Open workspace" : "Join workspace"}</Button>
            <button type="button" className="btn ghost sm" onClick={leave}>Not now</button>
          </>
        )}
      </div>
    </div>
  );
}
