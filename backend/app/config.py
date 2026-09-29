import os

from dotenv import load_dotenv

load_dotenv()


def _csv(name: str, default: str) -> list[str]:
    return [item.strip() for item in os.getenv(name, default).split(",") if item.strip()]


class Settings:
    MONGODB_URI: str = os.getenv("MONGODB_URI", "mongodb://localhost:27017")
    MONGODB_DB: str = os.getenv("MONGODB_DB", "NZBD")
    ADMIN_JWT_SECRET: str = os.getenv("ADMIN_JWT_SECRET", "")
    ADMIN_TOKEN_EXPIRE_MINUTES: int = int(os.getenv("ADMIN_TOKEN_EXPIRE_MINUTES", "120"))
    CORS_ALLOWED_ORIGINS: list[str] = _csv("CORS_ALLOWED_ORIGINS", "http://localhost:8080")
    JWT_ALGORITHM: str = "HS256"


settings = Settings()

if not settings.ADMIN_JWT_SECRET or settings.ADMIN_JWT_SECRET == "change-me":
    raise RuntimeError("ADMIN_JWT_SECRET must be set to a strong random value in .env")
