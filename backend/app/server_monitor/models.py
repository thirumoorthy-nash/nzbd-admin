from typing import Literal

from pydantic import BaseModel, Field

HistoryRange = Literal["15m", "1h", "24h"]
RANGE_SECONDS: dict[HistoryRange, int] = {"15m": 900, "1h": 3600, "24h": 86400}


class RunOwner(BaseModel):
    user_id: str
    run_id: str | None = None


class ProcessUsage(BaseModel):
    pid: int
    name: str
    cpu_percent: float | None
    rss_bytes: int
    main_core: int | None
    runtime_seconds: int
    owner: RunOwner | None = None


class CoreUsage(BaseModel):
    core: int
    cpu_percent: float | None
    process_name: str | None = None
    pid: int | None = None


class ServiceStatus(BaseModel):
    name: str
    status: Literal["running", "stopped", "unknown"]
    uptime_seconds: int | None = None


class DiskUsage(BaseModel):
    used_bytes: int
    total_bytes: int
    percent: float


class Snapshot(BaseModel):
    sampled_at: int
    cpu_percent: float | None
    ram_used_bytes: int | None
    ram_total_bytes: int | None
    users_online: int | None
    load_average: tuple[float, float, float] | None
    cores: list[CoreUsage]
    processes: list[ProcessUsage]
    disk: DiskUsage | None = None
    services: list[ServiceStatus] = Field(default_factory=list)
    unavailable: list[Literal["cpu", "ram", "load", "processes", "core_attribution", "users_online", "run_owners", "disk", "services"]]


class HistoryPoint(BaseModel):
    sampled_at: int
    cpu_percent: float | None
    ram_used_bytes: int | None
    users_online: float | None


class History(BaseModel):
    bucket_seconds: int
    points: list[HistoryPoint]
