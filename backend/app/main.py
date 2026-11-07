from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app import database
from app.config import settings
from app.routers import auth, invoices, users


@asynccontextmanager
async def lifespan(_: FastAPI):
    database.connect()
    yield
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
app.include_router(users.router)
app.include_router(invoices.router)


@app.get("/api/admin/health")
async def health() -> dict[str, str]:
    return {"status": "ok"}
