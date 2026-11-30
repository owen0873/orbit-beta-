"""Application settings, read from environment variables (or a local .env file)."""
from functools import lru_cache

from cryptography.fernet import Fernet, MultiFernet
from pydantic import model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    environment: str = "development"
    database_url: str
    db_pool_max: int = 10

    supabase_url: str | None = None
    supabase_jwt_secret: str | None = None
    jwt_audience: str = "authenticated"

    encryption_key: str          # comma-separated Fernet keys, newest first
    state_signing_key: str
    frontend_origin: str = "http://localhost:5173"
    backend_public_url: str = "http://localhost:8000"

    frontend_integrations_path: str = "/integrations"   # where users land after connecting an account
    stripe_api_version: str = "2024-06-20"               # keep in step with your Stripe webhook endpoint's version
    stripe_backfill_days: int = 730                      # how much Stripe history the first sync imports
    inbox_max_attempts: int = 5
    inbox_poll_seconds: int = 30

    # Integration credentials: optional until the matching stage/integration is used.
    stripe_secret_key: str | None = None
    stripe_connect_client_id: str | None = None
    stripe_connect_webhook_secret: str | None = None
    stripe_platform_webhook_secret: str | None = None
    github_app_id: str | None = None
    github_app_private_key: str | None = None
    github_webhook_secret: str | None = None
    github_app_slug: str | None = None

    @model_validator(mode="after")
    def _validate(self) -> "Settings":
        if not (self.supabase_jwt_secret or self.supabase_url):
            raise ValueError("Set SUPABASE_JWT_SECRET and/or SUPABASE_URL so tokens can be verified")
        if len(self.state_signing_key) < 32:
            raise ValueError("STATE_SIGNING_KEY must be at least 32 characters")
        keys = [k.strip() for k in self.encryption_key.split(",") if k.strip()]
        if not keys:
            raise ValueError("ENCRYPTION_KEY is required")
        try:
            MultiFernet([Fernet(k) for k in keys])
        except Exception as exc:  # invalid base64 / wrong length
            raise ValueError("ENCRYPTION_KEY must be one or more valid Fernet keys") from exc
        return self

    @property
    def is_production(self) -> bool:
        return self.environment.lower() == "production"


@lru_cache
def get_settings() -> Settings:
    return Settings()  # type: ignore[call-arg]
