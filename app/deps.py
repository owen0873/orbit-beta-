"""FastAPI dependencies: current user and workspace membership.
Every workspace-scoped route must depend on workspace_ctx (or require_role). The database uses the
service role, so this check is what keeps one workspace's data away from another."""
from dataclasses import dataclass
from uuid import UUID

from fastapi import Depends, HTTPException, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from .config import Settings, get_settings
from .security.auth import AuthError, AuthUser, verify_token

_bearer = HTTPBearer(auto_error=False)
_UNAUTH = {"WWW-Authenticate": "Bearer"}


def get_pool(request: Request):
    return request.app.state.pool


def current_user(
    creds: HTTPAuthorizationCredentials | None = Depends(_bearer),
    settings: Settings = Depends(get_settings),
) -> AuthUser:
    # Sync on purpose: FastAPI runs it in a threadpool, so a JWKS fetch never blocks the event loop.
    if creds is None:
        raise HTTPException(401, "Not authenticated", headers=_UNAUTH)
    try:
        return verify_token(creds.credentials, settings)
    except AuthError:
        raise HTTPException(401, "Invalid or expired token", headers=_UNAUTH)


@dataclass(frozen=True)
class WorkspaceCtx:
    workspace_id: UUID
    user_id: UUID
    role: str
    is_demo: bool


async def workspace_ctx(
    workspace_id: UUID, user: AuthUser = Depends(current_user), pool=Depends(get_pool)
) -> WorkspaceCtx:
    async with pool.connection() as conn:
        cur = await conn.execute(
            """select m.role, w.is_demo from workspace_members m
               join workspaces w on w.id = m.workspace_id
               where m.workspace_id = %s and m.user_id = %s""",
            (workspace_id, user.id),
        )
        row = await cur.fetchone()
    if row is None:
        # 404, not 403: don't reveal whether a workspace exists to non-members.
        raise HTTPException(404, "Workspace not found")
    return WorkspaceCtx(workspace_id, user.id, row["role"], row["is_demo"])


def require_role(*roles: str):
    async def dep(ctx: WorkspaceCtx = Depends(workspace_ctx)) -> WorkspaceCtx:
        if ctx.role not in roles:
            raise HTTPException(403, "Insufficient permissions")
        return ctx

    return dep
