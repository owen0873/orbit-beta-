import type { Role } from "../../api/types";

export const ROLE_LABEL: Record<Role, string> = { owner: "Owner", admin: "Admin", member: "Member", viewer: "Viewer" };

/** What each role can really do (these match the checks in the database, not just what the pages hide). */
export const ROLE_HELP: Record<Role, string> = {
  owner: "Everything, including inviting admins, handing the workspace over and deleting it.",
  admin: "Connects and disconnects services, sees banking, renames the workspace, and invites and manages members and viewers.",
  member: "Sees everything except banking, and can log expenses.",
  viewer: "Sees everything except banking. Can't change anything.",
};

/** The roles a person may give to others: owners can make admins, admins only members and viewers. */
export function assignableRoles(mine: Role | string | null | undefined): Exclude<Role, "owner">[] {
  return mine === "owner" ? ["admin", "member", "viewer"] : mine === "admin" ? ["member", "viewer"] : [];
}

/** Can `mine` change or remove someone who is `theirs`? (Never the owner, never themselves.) */
export function canManageMember(mine: Role | string | null | undefined, theirs: Role, isYou: boolean): boolean {
  if (isYou || theirs === "owner") return false;
  return mine === "owner" || (mine === "admin" && theirs !== "admin");
}
