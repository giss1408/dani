import asyncio
import contextlib
from collections.abc import AsyncIterator

from fastapi import FastAPI
from regisse_kit.headers import install_security_headers
from regisse_kit.health import health_router
from regisse_kit.observability import install_observability
from sqlalchemy import text

from app.config import get_settings
from app.db import SessionLocal
from app.errors import install_error_handlers
from app.routers import books, calc, company, reminders, webhooks
from app.services import reminders as reminder_service


async def _check_db() -> None:
    async with SessionLocal() as s:
        await s.execute(text("select 1"))


@contextlib.asynccontextmanager
async def lifespan(_: FastAPI) -> AsyncIterator[None]:
    job = asyncio.create_task(reminder_service.run_forever()) if get_settings().scheduler_on else None
    yield
    if job:
        job.cancel()


def create_app() -> FastAPI:
    s = get_settings()
    app = FastAPI(lifespan=lifespan, title="dani API", version="0.5.0", docs_url=None if s.env == "prod" else "/docs", redoc_url=None, openapi_url=None if s.env == "prod" else "/openapi.json")
    install_security_headers(app, prod=s.env == "prod")
    install_observability(app, "dani", metrics_token=s.metrics_token or None)
    install_error_handlers(app)
    app.include_router(health_router({"db": _check_db}))
    for r in (books.router, calc.router, company.router, reminders.router, webhooks.router):
        app.include_router(r)
    return app


app = create_app()
