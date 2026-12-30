import os
from pathlib import Path

from dotenv import load_dotenv

load_dotenv()


def _csv(name: str, default: str) -> list[str]:
    return [item.strip() for item in os.getenv(name, default).split(",") if item.strip()]


class Settings:
    MONGODB_URI: str = os.getenv("MONGODB_URI", "mongodb://localhost:27017")
    MONGODB_DB: str = os.getenv("MONGODB_DB", "NZBD")
    ADMIN_JWT_SECRET: str = os.getenv("ADMIN_JWT_SECRET", "")
    ADMIN_TOKEN_EXPIRE_MINUTES: int = int(os.getenv("ADMIN_TOKEN_EXPIRE_MINUTES", "120"))
    # Encrypts authenticator secrets. Two-factor sign-in cannot be set up without it.
    ADMIN_MFA_KEY: str = os.getenv("ADMIN_MFA_KEY", "").strip()
    # Refuse every page except Security until the admin has set up two-factor sign-in
    ADMIN_REQUIRE_MFA: bool = os.getenv("ADMIN_REQUIRE_MFA", "0") == "1"
    SERVER_MONITOR_DB_PATH: Path = Path(os.getenv(
        "SERVER_MONITOR_DB_PATH", str(Path.home() / ".local/state/nzbd-admin/server-monitor.sqlite3"),
    )).expanduser().resolve()
    SERVER_MONITOR_PM2_HOME: Path = Path(os.getenv(
        "SERVER_MONITOR_PM2_HOME", os.getenv("PM2_HOME", str(Path.home() / ".pm2")),
    )).expanduser()

    SERVER_ALERTS_ENABLED: bool = os.getenv("SERVER_ALERTS_ENABLED", "0") == "1"
    SERVER_ALERT_RECIPIENTS: list[str] = _csv("SERVER_ALERT_RECIPIENTS", "")
    SERVER_ALERT_SERVICES: list[str] = _csv("SERVER_ALERT_SERVICES", "")
    SERVER_ALERT_CPU_PERCENT: float = float(os.getenv("SERVER_ALERT_CPU_PERCENT", "90"))
    SERVER_ALERT_RAM_PERCENT: float = float(os.getenv("SERVER_ALERT_RAM_PERCENT", "90"))
    SERVER_ALERT_DISK_PERCENT: float = float(os.getenv("SERVER_ALERT_DISK_PERCENT", "90"))
    SERVER_ALERT_SUSTAIN_SECONDS: int = int(os.getenv("SERVER_ALERT_SUSTAIN_SECONDS", "300"))
    SERVER_ALERT_REPEAT_SECONDS: int = int(os.getenv("SERVER_ALERT_REPEAT_SECONDS", "1800"))

    # 0 turns either check off
    SERVER_ALERT_FAILED_RUNS: int = int(os.getenv("SERVER_ALERT_FAILED_RUNS", "10"))
    SERVER_ALERT_STUCK_MINUTES: int = int(os.getenv("SERVER_ALERT_STUCK_MINUTES", "60"))
    # Requested every minute while MongoDB and the main API work, for an outside "missed ping" alarm
    SERVER_HEARTBEAT_URL: str = os.getenv("SERVER_HEARTBEAT_URL", "").strip()

    CORS_ALLOWED_ORIGINS: list[str] = _csv("CORS_ALLOWED_ORIGINS", "http://localhost:8080")
    JWT_ALGORITHM: str = "HS256"
    # Same SMTP account nzbd-backend uses for its emails
    SMTP_SERVER: str = os.getenv("SMTP_SERVER", "smtp.office365.com")
    SMTP_PORT: int = int(os.getenv("SMTP_PORT", "587"))
    SMTP_USERNAME: str = os.getenv("SMTP_USERNAME", "")
    SMTP_PASSWORD: str = os.getenv("SMTP_PASSWORD", "")
    SMTP_FROM_EMAIL: str = os.getenv("SMTP_FROM_EMAIL", "") or os.getenv("SMTP_USERNAME", "")
    FRONTEND_URL: str = os.getenv("FRONTEND_URL", "http://localhost:3000").rstrip("/")
    # Main nzbd-backend API, used for invoices / credits (never written from here directly)
    MAIN_API_BASE_URL: str = os.getenv("MAIN_API_BASE_URL", "http://localhost:8000").rstrip("/")
    # Must equal PAYMENTS_ADMIN_SERVICE_KEY in nzbd-backend's .env (32+ chars)
    MAIN_API_SERVICE_KEY: str = os.getenv("MAIN_API_SERVICE_KEY", "").strip()
    # Optional comma-separated addresses copied on every invoice email (e.g. accounts@)
    INVOICE_EMAIL_CC: list[str] = _csv("INVOICE_EMAIL_CC", "")


settings = Settings()

if not settings.ADMIN_JWT_SECRET or settings.ADMIN_JWT_SECRET == "change-me":
    raise RuntimeError("ADMIN_JWT_SECRET must be set to a strong random value in .env")
