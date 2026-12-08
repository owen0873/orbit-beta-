import { useState } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "../../auth/AuthProvider";
import { passwordProblem, MIN_PASSWORD } from "../../auth/ResetPassword";
import { useDeleteAccount, useWorkspaces } from "../../api/hooks";
import { Button, Card, Field, Modal } from "../../components/ui";

const errorText = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong. Try again.");

export function AccountSettings() {
  const { email, setPassword, signOut } = useAuth();
  const [pw, setPw] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [deleting, setDeleting] = useState(false);

  async function change(e: React.FormEvent) {
    e.preventDefault();
    const problem = passwordProblem(pw, again);
    if (problem) { setNote({ ok: false, text: problem }); return; }
    setBusy(true); setNote(null);
    const err = await setPassword(pw);
    setBusy(false);
    if (err) setNote({ ok: false, text: err });
    else { setNote({ ok: true, text: "Password updated." }); setPw(""); setAgain(""); }
  }

  return (
    <Card title="Account" sub={email ? `Signed in as ${email}` : undefined}>
      <div className="stack">
        <form className="stack" onSubmit={change} autoComplete="off">
          <b>Change your password</b>
          <div className="row wrap" style={{ alignItems: "flex-start" }}>
            <div className="grow" style={{ flexBasis: 220 }}><Field label="New password" hint={`At least ${MIN_PASSWORD} characters.`}>{(id) => <input id={id} className="input" type="password" autoComplete="new-password" value={pw} style={{ width: "100%" }} onChange={(e) => setPw(e.target.value)} />}</Field></div>
            <div className="grow" style={{ flexBasis: 220 }}><Field label="Confirm new password">{(id) => <input id={id} className="input" type="password" autoComplete="new-password" value={again} style={{ width: "100%" }} onChange={(e) => setAgain(e.target.value)} />}</Field></div>
          </div>
          {note && <p className={note.ok ? "muted" : "neg"} role={note.ok ? "status" : "alert"}>{note.text}</p>}
          <div><Button type="submit" variant="primary" loading={busy} disabled={!pw && !again}>Update password</Button></div>
        </form>

        <hr style={{ border: 0, borderTop: "1px solid var(--line, #2a2e3a)", margin: "4px 0" }} />
        <div className="row wrap">
          <div className="grow"><b>Delete your account</b><p className="muted" style={{ fontSize: 13.5 }}>Removes you from every workspace and erases your sign-in. Workspaces you own have to be deleted or handed over first.</p></div>
          <Button variant="danger" onClick={() => setDeleting(true)}>Delete account…</Button>
        </div>
      </div>
      {deleting && <DeleteAccount onClose={() => setDeleting(false)} signOut={signOut} />}
    </Card>
  );
}

function DeleteAccount({ onClose, signOut }: { onClose: () => void; signOut: () => Promise<void> }) {
  const { email } = useAuth();
  const workspaces = useWorkspaces();
  const del = useDeleteAccount();
  const [typed, setTyped] = useState("");
  const owned = (workspaces.data ?? []).filter((w) => w.role === "owner" && !w.is_demo);
  const ready = workspaces.isSuccess && owned.length === 0;
  const matches = !!email && typed.trim().toLowerCase() === email.toLowerCase();

  return (
    <Modal open onClose={onClose} title="Delete your account">
      <div className="stack">
        {workspaces.isLoading ? <p className="muted">Checking your workspaces…</p> : owned.length > 0 ? (
          <>
            <p>You still own {owned.length === 1 ? "a workspace" : `${owned.length} workspaces`}: <b>{owned.map((w) => w.name).join(", ")}</b>.</p>
            <p className="muted">Delete {owned.length === 1 ? "it" : "them"} or hand {owned.length === 1 ? "it" : "them"} over to someone else first, in <b>Settings</b> of {owned.length === 1 ? "that workspace" : "each one"}. Then come back here.</p>
            <div className="row">{owned.slice(0, 3).map((w) => <Link key={w.id} className="btn sm" to={`/${w.id}/settings`} onClick={onClose}>Open {w.name}</Link>)}</div>
          </>
        ) : (
          <>
            <p>This permanently deletes your BLOOM account and removes you from every workspace you're in. Any demo workspaces you made go with it. It can't be undone.</p>
            <p className="muted">Services you connected stay connected to the workspaces they belong to. Disconnect them first if you want BLOOM cut off.</p>
            <Field label={`Type ${email ?? "your email"} to confirm`}>{(id) => <input id={id} className="input" value={typed} autoComplete="off" style={{ width: "100%" }} onChange={(e) => setTyped(e.target.value)} />}</Field>
          </>
        )}
        {del.isError && <p className="neg" role="alert">{errorText(del.error)}</p>}
        <div className="row">
          <Button type="button" onClick={onClose}>{ready ? "Cancel" : "Close"}</Button>
          {ready && <Button className="right" variant="danger" disabled={!matches} loading={del.isPending} onClick={() => del.mutate(typed.trim(), { onSuccess: () => void signOut() })}>Delete my account</Button>}
        </div>
      </div>
    </Modal>
  );
}
