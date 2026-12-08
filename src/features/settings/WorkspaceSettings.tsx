import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useDeleteDemoWorkspace, useDeleteWorkspace, useIntegrations, useLeaveWorkspace, useRenameWorkspace } from "../../api/hooks";
import type { Role } from "../../api/types";
import { useWorkspace } from "../../workspace/WorkspaceContext";
import { Badge, Button, Card, Field, Modal } from "../../components/ui";
import { dateLong } from "../../lib/format";
import { labelOf } from "../integrations/providers";
import { ROLE_HELP, ROLE_LABEL } from "./roles";

const errorText = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong. Try again.");

export function WorkspaceSettings() {
  const { workspace } = useWorkspace();
  const nav = useNavigate();
  const role = workspace.role as Role;
  const demo = !!workspace.is_demo;
  const canRename = role === "owner" || role === "admin";
  const rename = useRenameWorkspace(workspace.id);
  const leave = useLeaveWorkspace(workspace.id);
  const [name, setName] = useState(workspace.name);
  const [deleting, setDeleting] = useState(false);
  useEffect(() => setName(workspace.name), [workspace.name]);
  const clean = name.trim();
  const changed = clean !== workspace.name && clean.length >= 1 && clean.length <= 120;

  return (
    <Card title="Workspace" sub={demo ? "A demo workspace: sample data, only visible to you." : undefined}>
      <div className="stack">
        {canRename ? (
          <form className="row wrap" style={{ alignItems: "flex-end" }} onSubmit={(e) => { e.preventDefault(); if (changed) rename.mutate(clean); }}>
            <div className="grow" style={{ flexBasis: 260 }}><Field label="Workspace name">{(id) => <input id={id} className="input" value={name} maxLength={120} style={{ width: "100%" }} onChange={(e) => setName(e.target.value)} />}</Field></div>
            <Button type="submit" variant="primary" disabled={!changed} loading={rename.isPending}>Save name</Button>
          </form>
        ) : <div><span className="muted" style={{ fontSize: 13 }}>Workspace name</span><div style={{ fontWeight: 600 }}>{workspace.name}</div></div>}
        {rename.isError && <p className="neg" role="alert">{errorText(rename.error)}</p>}
        <div className="row wrap" style={{ gap: 18 }}>
          <div><span className="muted" style={{ fontSize: 13 }}>Your role</span><div><Badge kind={role === "owner" ? "accent" : undefined} plain={role !== "owner"}>{ROLE_LABEL[role] ?? role}</Badge></div></div>
          <div><span className="muted" style={{ fontSize: 13 }}>Created</span><div>{dateLong(workspace.created_at)}</div></div>
        </div>
        <p className="faint" style={{ fontSize: 12.5 }}>{ROLE_HELP[role]}</p>

        <hr style={{ border: 0, borderTop: "1px solid var(--line, #2a2e3a)", margin: "4px 0" }} />
        {role === "owner" ? (
          <div className="row wrap">
            <div className="grow"><b>Delete this workspace</b><p className="muted" style={{ fontSize: 13.5 }}>Removes the workspace for everyone in it, along with the data imported into it. This can't be undone.</p></div>
            <Button variant="danger" onClick={() => setDeleting(true)}>Delete workspace…</Button>
          </div>
        ) : (
          <div className="row wrap">
            <div className="grow"><b>Leave this workspace</b><p className="muted" style={{ fontSize: 13.5 }}>You lose access until someone invites you again. The workspace and its data stay with the others.</p></div>
            <Button variant="danger" loading={leave.isPending}
              onClick={() => { if (window.confirm(`Leave ${workspace.name}? You'll need a new invitation to come back.`)) leave.mutate(undefined, { onSuccess: () => nav("/", { replace: true }) }); }}>Leave workspace</Button>
          </div>
        )}
        {leave.isError && <p className="neg" role="alert">{errorText(leave.error)}</p>}
      </div>
      {deleting && <DeleteWorkspace onClose={() => setDeleting(false)} />}
    </Card>
  );
}

function DeleteWorkspace({ onClose }: { onClose: () => void }) {
  const { workspace } = useWorkspace();
  const nav = useNavigate();
  const demo = !!workspace.is_demo;
  const integrations = useIntegrations(workspace.id);
  const real = useDeleteWorkspace(workspace.id);
  const sample = useDeleteDemoWorkspace();
  const [typed, setTyped] = useState("");
  const live = demo ? [] : (integrations.data ?? []).filter((i) => i.status !== "disconnected");
  const pending = demo ? sample.isPending : real.isPending;
  const error = demo ? sample.error : real.error;
  const done = () => nav("/", { replace: true });
  const run = () => (demo ? sample.mutate(workspace.id, { onSuccess: done }) : real.mutate(undefined, { onSuccess: done }));
  const ok = typed.trim() === workspace.name && !pending && (demo || integrations.isSuccess);

  return (
    <Modal open onClose={onClose} title="Delete workspace">
      <div className="stack">
        <p>This permanently deletes <b>{workspace.name}</b>: its people, invitations and everything imported into it.</p>
        {live.length > 0 && (
          <p className="muted">BLOOM first disconnects {live.length === 1 ? "the connected service" : `all ${live.length} connected services`} ({live.map((i) => i.display_name || labelOf(i.provider)).join(", ")}), asking each to cut BLOOM's access. If that fails, nothing is deleted.</p>
        )}
        <Field label={`Type "${workspace.name}" to confirm`}>{(id) => <input id={id} className="input" value={typed} autoComplete="off" style={{ width: "100%" }} onChange={(e) => setTyped(e.target.value)} />}</Field>
        {error && <p className="neg" role="alert">{errorText(error)}</p>}
        <div className="row">
          <Button type="button" onClick={onClose}>Cancel</Button>
          <Button className="right" variant="danger" disabled={!ok} loading={pending} onClick={run}>Delete forever</Button>
        </div>
      </div>
    </Modal>
  );
}
