from fastapi import APIRouter, Depends, HTTPException

from ..deps import WorkspaceCtx, current_user, get_pool, workspace_ctx
from ..schemas.common import WorkspaceCreate, WorkspaceOut
from ..security.auth import AuthUser

router = APIRouter(prefix="/workspaces", tags=["workspaces"])
MAX_OWNED_WORKSPACES = 20


@router.post("", response_model=WorkspaceOut, status_code=201)
async def create_workspace(body: WorkspaceCreate, user: AuthUser = Depends(current_user), pool=Depends(get_pool)):
    async with pool.connection() as conn:
        async with conn.transaction():
            cur = await conn.execute("select count(*) as n from workspaces where owner_id = %s", (user.id,))
            if (await cur.fetchone())["n"] >= MAX_OWNED_WORKSPACES:
                raise HTTPException(409, "Workspace limit reached")
            cur = await conn.execute(
                "insert into workspaces(name, owner_id) values (%s, %s) returning id, name, is_demo, created_at",
                (body.name, user.id),  # a trigger adds the owner to workspace_members
            )
            row = await cur.fetchone()
    return {**row, "role": "owner"}


@router.get("", response_model=list[WorkspaceOut])
async def list_workspaces(user: AuthUser = Depends(current_user), pool=Depends(get_pool)):
    async with pool.connection() as conn:
        cur = await conn.execute(
            """select w.id, w.name, w.is_demo, w.created_at, m.role
               from workspace_members m join workspaces w on w.id = m.workspace_id
               where m.user_id = %s order by w.created_at""",
            (user.id,),
        )
        return await cur.fetchall()


@router.get("/{workspace_id}", response_model=WorkspaceOut)
async def get_workspace(ctx: WorkspaceCtx = Depends(workspace_ctx), pool=Depends(get_pool)):
    async with pool.connection() as conn:
        cur = await conn.execute(
            "select id, name, is_demo, created_at from workspaces where id = %s", (ctx.workspace_id,)
        )
        row = await cur.fetchone()
    return {**row, "role": ctx.role}
