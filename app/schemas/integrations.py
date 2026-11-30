from datetime import datetime
from uuid import UUID

from pydantic import BaseModel


class IntegrationOut(BaseModel):
    id: UUID
    provider: str
    status: str                       # pending | connected | error | disconnected
    display_name: str | None
    external_account_id: str | None
    last_synced_at: datetime | None
    last_error: str | None


class ConnectOut(BaseModel):
    url: str


class SyncRunOut(BaseModel):
    id: UUID
    kind: str
    status: str                       # running | succeeded | failed
    started_at: datetime
    finished_at: datetime | None
    stats: dict
    error: str | None
