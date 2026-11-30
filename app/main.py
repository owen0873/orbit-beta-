import asyncio
import contextlib
import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from .config import get_settings
from .db import create_pool
from .routers import customers, integrations, revenue, webhooks_stripe, workspaces
from .services.inbox import process_pending

logger = logging.getLogger("orbit")


async def _inbox_loop(pool, settings) -> None:
    """Retries failed/unprocessed webhook events. Webhook routes also trigger processing immediately."""
    while True:
        try:
            await process_pending(pool, max_attempts=settings.inbox_max_attempts)
        except Exception:  # noqa: BLE001
            logger.exception("inbox loop error")
        await asyncio.sleep(settings.inbox_poll_seconds)


@asynccontextmanager
async def lifespan(app: FastAPI):
    settings = get_settings()
    app.state.pool = await create_pool(settings)
    task = asyncio.create_task(_inbox_loop(app.state.pool, settings))
    try:
        yield
    finally:
        task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await task
        await app.state.pool.close()


def create_app() -> FastAPI:
    settings = get_settings()
    app = FastAPI(
        title="ORBIT API", lifespan=lifespan,
        docs_url=None if settings.is_production else "/docs",
        redoc_url=None, openapi_url=None if settings.is_production else "/openapi.json",
    )
    app.add_middleware(
        CORSMiddleware, allow_origins=[settings.frontend_origin], allow_credentials=False,
        allow_methods=["GET", "POST", "PATCH", "DELETE"], allow_headers=["Authorization", "Content-Type"],
    )

    @app.exception_handler(Exception)
    async def unhandled(_: Request, exc: Exception):
        logger.exception("unhandled error")
        return JSONResponse({"detail": "Internal server error"}, status_code=500)  # never leak internals

    @app.get("/healthz", tags=["system"])
    async def healthz(request: Request):
        async with request.app.state.pool.connection() as conn:
            await conn.execute("select 1")
        return {"status": "ok"}

    app.include_router(workspaces.router)
    app.include_router(integrations.router)
    app.include_router(webhooks_stripe.router)
    app.include_router(revenue.router)
    app.include_router(customers.router)
    return app


app = create_app()
