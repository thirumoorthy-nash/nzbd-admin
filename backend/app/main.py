import asyncio
import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app import admin_audit, database, login_limits, security
from app.config import settings
from app.routers import activity, announcement, audit, auth, credits, invoices, server, support, team, users
from app.server_monitor.service import sample_server
from app.server_monitor.store import SampleStore


logger = logging.getLogger(__name__)


async def ensure_admin_indexes():
    for setup in (admin_audit.ensure_indexes, login_limits.ensure_indexes, security.ensure_indexes):
        try:
            await asyncio.wait_for(setup(), timeout=6)
        except Exception:
            logger.warning("Admin index setup failed module=%s", setup.__module__)


@asynccontextmanager
async def lifespan(application: FastAPI):
    database.connect()
    indexes = asyncio.create_task(ensure_admin_indexes())
    samples = SampleStore(settings.SERVER_MONITOR_DB_PATH)
    application.state.server_samples = samples
    stop = asyncio.Event()
    sampler = asyncio.create_task(sample_server(samples, settings.SERVER_MONITOR_PM2_HOME / "pids", stop))
    try:
        yield
    finally:
        stop.set()
        try:
            await sampler
        finally:
            indexes.cancel()
            await asyncio.gather(indexes, return_exceptions=True)
            database.close()


app = FastAPI(title="NZBD Admin API", version="1.0.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.CORS_ALLOWED_ORIGINS,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PATCH"],
    allow_headers=["Authorization", "Content-Type"],
)

app.include_router(auth.router)
app.include_router(audit.router)
app.include_router(users.router)
app.include_router(invoices.router)
app.include_router(activity.router)
app.include_router(server.router)
app.include_router(support.router)
app.include_router(credits.router)
app.include_router(announcement.router)
app.include_router(team.router)


@app.get("/api/admin/health")
async def health() -> dict[str, str]:
    return {"status": "ok"}
