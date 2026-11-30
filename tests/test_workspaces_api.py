import uuid

import pytest
from fastapi import Depends
from fastapi.testclient import TestClient

from app.deps import WorkspaceCtx, require_role
from app.main import create_app
from tests.conftest import make_token


@pytest.fixture
def client(db_url):
    app = create_app()

    @app.get("/workspaces/{workspace_id}/_admin-only")
    async def admin_only(ctx: WorkspaceCtx = Depends(require_role("owner", "admin"))):
        return {"role": ctx.role}

    with TestClient(app) as c:
        yield c


def auth(uid):
    return {"Authorization": f"Bearer {make_token(uid)}"}


def test_health(client):
    assert client.get("/healthz").json() == {"status": "ok"}


def test_requires_valid_token(client):
    assert client.get("/workspaces").status_code == 401
    assert client.get("/workspaces", headers={"Authorization": "Bearer junk"}).status_code == 401


def test_create_list_and_isolation(client, make_user, sync_conn):
    a, b = make_user(), make_user()
    r = client.post("/workspaces", json={"name": "  Acme  "}, headers=auth(a))
    assert r.status_code == 201 and r.json()["name"] == "Acme" and r.json()["role"] == "owner"
    wid = r.json()["id"]
    # owner was added as a member by the database trigger
    assert sync_conn.execute("select role from workspace_members where workspace_id=%s and user_id=%s", (wid, a)).fetchone()[0] == "owner"

    assert [w["id"] for w in client.get("/workspaces", headers=auth(a)).json()] == [wid]
    assert client.get("/workspaces", headers=auth(b)).json() == []
    assert client.get(f"/workspaces/{wid}", headers=auth(a)).status_code == 200
    assert client.get(f"/workspaces/{wid}", headers=auth(b)).status_code == 404      # non-member can't even see it exists
    assert client.get(f"/workspaces/{uuid.uuid4()}", headers=auth(a)).status_code == 404


@pytest.mark.parametrize("name", ["", "   ", "x" * 121])
def test_name_validation(client, make_user, name):
    assert client.post("/workspaces", json={"name": name}, headers=auth(make_user())).status_code == 422


def test_role_gate(client, make_user, sync_conn):
    owner, viewer = make_user(), make_user()
    wid = client.post("/workspaces", json={"name": "Roles"}, headers=auth(owner)).json()["id"]
    sync_conn.execute("insert into workspace_members(workspace_id,user_id,role) values (%s,%s,'viewer')", (wid, viewer))
    assert client.get(f"/workspaces/{wid}/_admin-only", headers=auth(owner)).json() == {"role": "owner"}
    assert client.get(f"/workspaces/{wid}/_admin-only", headers=auth(viewer)).status_code == 403
    assert client.get(f"/workspaces/{wid}", headers=auth(viewer)).status_code == 200   # viewers can still read


def test_workspace_limit(client, make_user):
    u = make_user()
    for i in range(20):
        assert client.post("/workspaces", json={"name": f"w{i}"}, headers=auth(u)).status_code == 201
    assert client.post("/workspaces", json={"name": "one too many"}, headers=auth(u)).status_code == 409
