import { useState } from "react";
import { useCreateInvite, useInvites, useMembers, useRemoveMember, useRevokeInvite, useSetMemberRole, useTransferOwnership } from "../../api/hooks";
import type { CreatedInvite, Invite, Role } from "../../api/types";
import { Badge, Banner, Button, Card, ErrorState, Field, Modal, Skeleton } from "../../components/ui";
import { IconCopy, IconTrash } from "../../components/icons";
import { dateLong } from "../../lib/format";
import { ROLE_HELP, ROLE_LABEL, assignableRoles, canManageMember } from "./roles";

const errorText = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong. Try again.");
const inviteLink = (token: string) => `${window.location.origin}/invite/${token}`;
/** An address that, if it has to wrap on a narrow screen, breaks after the @ rather than in the middle of a word. */
function Addr({ value }: { value: string }) {
  const at = value.indexOf("@");
  return at < 0 ? <>{value}</> : <>{value.slice(0, at + 1)}<wbr />{value.slice(at + 1)}</>;
}

/** The people in a workspace, who may do what, and how to bring someone in. */
export function TeamSettings({ ws, role, demo }: { ws: string; role: Role; demo: boolean }) {
  const members = useMembers(ws);
  const canInvite = (role === "owner" || role === "admin") && !demo;
  const roles = assignableRoles(role);
  const setRole = useSetMemberRole(ws);
  const remove = useRemoveMember(ws);
  const [handover, setHandover] = useState(false);
  const rows = members.data ?? [];
  const problem = setRole.isError ? errorText(setRole.error) : remove.isError ? errorText(remove.error) : null;

  return (
    <>
      <Card title="Team" sub={`${rows.length || "…"} ${rows.length === 1 ? "person" : "people"} in this workspace`}
        actions={role === "owner" && !demo && rows.length > 1 ? <Button size="sm" onClick={() => setHandover(true)}>Hand over ownership</Button> : undefined} flush>
        {members.isLoading ? <div style={{ padding: 18 }}><Skeleton h={120} /></div> : members.isError ? <ErrorState error={members.error} onRetry={() => members.refetch()} /> : (
          <div className="table-wrap"><table className="t tight">
            <thead><tr><th>Email</th><th>Role</th><th className="hide-sm">Joined</th><th /></tr></thead>
            <tbody>{rows.map((m) => {
              const manageable = canManageMember(role, m.role, m.is_you) && !demo;
              return (
                <tr key={m.user_id}>
                  <td className="cell-email trunc"><Addr value={m.email} />{m.is_you && <> <Badge plain>You</Badge></>}<span className="show-sm">Joined {dateLong(m.joined_at)}</span></td>
                  <td>
                    {manageable ? (
                      <select className="select" aria-label={`Role for ${m.email}`} value={m.role} disabled={setRole.isPending}
                        onChange={(e) => setRole.mutate({ user_id: m.user_id, role: e.target.value as Invite["role"] })}>
                        {roles.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
                      </select>
                    ) : <Badge kind={m.role === "owner" ? "accent" : undefined} plain={m.role !== "owner"}>{ROLE_LABEL[m.role]}</Badge>}
                  </td>
                  <td className="muted num hide-sm">{dateLong(m.joined_at)}</td>
                  <td className="r">
                    {manageable && (
                      <button className="btn icon sm ghost" aria-label={`Remove ${m.email}`} disabled={remove.isPending}
                        onClick={() => { if (window.confirm(`Remove ${m.email} from this workspace? They lose access straight away.`)) remove.mutate(m.user_id); }}><IconTrash /></button>
                    )}
                  </td>
                </tr>
              );
            })}</tbody>
          </table></div>
        )}
        {problem && <p className="neg" role="alert" style={{ padding: "0 18px 14px" }}>{problem}</p>}
        <details style={{ padding: "4px 18px 16px" }}>
          <summary className="faint" style={{ cursor: "pointer", fontSize: 13 }}>What can each role do?</summary>
          <div className="stack" style={{ gap: 6, marginTop: 10 }}>
            {(["owner", "admin", "member", "viewer"] as Role[]).map((r) => <p key={r} className="muted" style={{ fontSize: 13.5 }}><b>{ROLE_LABEL[r]}.</b> {ROLE_HELP[r]}</p>)}
          </div>
        </details>
      </Card>

      {canInvite ? <InviteCard ws={ws} roles={roles} /> : demo ? (
        <Card title="Invite people"><p className="muted">Demo workspaces hold sample data and are only for you. Create a real workspace to invite your team.</p></Card>
      ) : null}
      {handover && <HandOver ws={ws} onClose={() => setHandover(false)} />}
    </>
  );
}

function InviteCard({ ws, roles }: { ws: string; roles: Invite["role"][] }) {
  const invites = useInvites(ws, true);
  const create = useCreateInvite(ws);
  const revoke = useRevokeInvite(ws);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Invite["role"]>(roles.includes("member") ? "member" : roles[0]);
  const [made, setMade] = useState<CreatedInvite | null>(null);
  const list = invites.data ?? [];

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!email.trim() || create.isPending) return;
    setMade(null);
    create.mutate({ email: email.trim(), role }, { onSuccess: (r) => { setMade(r); setEmail(""); } });
  }

  return (
    <Card title="Invite someone" sub="BLOOM doesn't send email. You get a private link to send them yourself.">
      <form className="stack" onSubmit={submit}>
        <div className="row wrap" style={{ alignItems: "flex-end" }}>
          <div className="grow" style={{ flexBasis: 260 }}><Field label="Their email">{(id) => <input id={id} className="input" type="email" required value={email} placeholder="name@company.com" autoComplete="off" style={{ width: "100%" }} onChange={(e) => setEmail(e.target.value)} />}</Field></div>
          <div style={{ width: 150 }}><Field label="Role">{(id) => <select id={id} className="select" value={role} style={{ width: "100%" }} onChange={(e) => setRole(e.target.value as Invite["role"])}>{roles.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}</select>}</Field></div>
          <Button variant="primary" type="submit" loading={create.isPending} disabled={!email.trim()}>Create invite link</Button>
        </div>
        <p className="faint" style={{ fontSize: 12.5 }}>{ROLE_LABEL[role]}: {ROLE_HELP[role]}</p>
        {create.isError && <p className="neg" role="alert">{errorText(create.error)}</p>}
      </form>

      {made && <NewLink made={made} onDone={() => setMade(null)} />}

      {list.length > 0 && (
        <div style={{ marginTop: 18 }}>
          <h4 style={{ marginBottom: 8 }}>Waiting to join</h4>
          <div className="table-wrap"><table className="t tight">
            <thead><tr><th>Email</th><th className="hide-sm">Role</th><th className="hide-sm">Link works until</th><th /></tr></thead>
            <tbody>{list.map((i) => (
              <tr key={i.id}>
                <td className="cell-email trunc"><Addr value={i.email} /><span className="show-sm">{ROLE_LABEL[i.role]} · {i.expired ? "link expired" : `link works until ${dateLong(i.expires_at)}`}</span></td>
                <td className="hide-sm"><Badge plain>{ROLE_LABEL[i.role]}</Badge></td>
                <td className="muted num hide-sm">{i.expired ? <Badge kind="warn">Expired</Badge> : dateLong(i.expires_at)}</td>
                <td className="r"><Button size="sm" variant="ghost" disabled={revoke.isPending} onClick={() => revoke.mutate(i.id)} aria-label={`Cancel invitation for ${i.email}`}>Cancel</Button></td>
              </tr>))}</tbody>
          </table></div>
          <p className="faint" style={{ fontSize: 12.5, marginTop: 8 }}>A link can't be shown again after you leave it. If someone loses theirs, make a new link for the same address and the old one stops working.</p>
          {revoke.isError && <p className="neg" role="alert">{errorText(revoke.error)}</p>}
        </div>
      )}
      {invites.isError && <p className="neg" role="alert" style={{ marginTop: 12 }}>{errorText(invites.error)}</p>}
      {invites.isSuccess && list.length === 0 && !made && <p className="faint" style={{ fontSize: 12.5, marginTop: 14 }}>No one is waiting to join.</p>}
    </Card>
  );
}

function NewLink({ made, onDone }: { made: CreatedInvite; onDone: () => void }) {
  const link = inviteLink(made.token);
  const [copied, setCopied] = useState(false);
  async function copy() {
    try { await navigator.clipboard.writeText(link); setCopied(true); } catch { setCopied(false); }
  }
  return (
    <div style={{ marginTop: 16 }}>
      <Banner kind="good" action={<Button size="sm" variant="ghost" onClick={onDone}>Done</Button>}>
        Link ready for <b>{made.email}</b> ({ROLE_LABEL[made.role]}). Send it to them yourself, for example by message or email.
      </Banner>
      <div className="row" style={{ marginTop: 10 }}>
        <input className="input grow" readOnly value={link} aria-label="Invitation link" onFocus={(e) => e.currentTarget.select()} />
        <Button onClick={() => void copy()}><IconCopy />{copied ? "Copied" : "Copy link"}</Button>
      </div>
      <p className="faint" style={{ fontSize: 12.5, marginTop: 8 }}>
        It works once, only for {made.email}, until {dateLong(made.expires_at)}. BLOOM can't show it again, so copy it now.
      </p>
    </div>
  );
}

function HandOver({ ws, onClose }: { ws: string; onClose: () => void }) {
  const members = useMembers(ws);
  const transfer = useTransferOwnership(ws);
  const others = (members.data ?? []).filter((m) => !m.is_you);
  const [who, setWho] = useState("");
  const target = others.find((m) => m.user_id === who);
  return (
    <Modal open onClose={onClose} title="Hand over ownership">
      <div className="stack">
        <p className="muted">The new owner can delete this workspace and change everyone's role. You'll become an admin, and only the new owner can change that back.</p>
        <Field label="New owner">{(id) => (
          <select id={id} className="select" value={who} onChange={(e) => setWho(e.target.value)} style={{ width: "100%" }}>
            <option value="">Choose someone…</option>
            {others.map((m) => <option key={m.user_id} value={m.user_id}>{m.email} ({ROLE_LABEL[m.role]})</option>)}
          </select>
        )}</Field>
        {transfer.isError && <p className="neg" role="alert">{errorText(transfer.error)}</p>}
        <div className="row">
          <Button type="button" onClick={onClose}>Cancel</Button>
          <Button className="right" variant="danger" disabled={!target} loading={transfer.isPending} onClick={() => transfer.mutate(who, { onSuccess: onClose })}>Hand over to {target ? target.email : "…"}</Button>
        </div>
      </div>
    </Modal>
  );
}
