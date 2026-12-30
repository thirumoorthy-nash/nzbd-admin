from datetime import datetime
from typing import Literal, Optional

from pydantic import BaseModel, Field


class LoginResponse(BaseModel):
    # Without a token, ``mfa_challenge`` must be exchanged with a two-factor code first
    access_token: Optional[str] = None
    token_type: str = "bearer"
    admin: Optional["AdminInfo"] = None
    mfa_challenge: Optional[str] = None


class AdminInfo(BaseModel):
    admin_id: str
    username: str
    email: str
    role: str = "owner"
    permissions: list[str] = []
    mfa_enabled: bool = False
    # Every page but Security is refused until two-factor sign-in is set up
    mfa_required: bool = False


class UserOut(BaseModel):
    user_id: str
    username: str
    email: str
    first_name: Optional[str] = None
    last_name: Optional[str] = None
    company_name: Optional[str] = None
    phone_number: Optional[str] = None
    is_active: bool
    email_verified: bool = False
    created_at: Optional[datetime] = None
    last_login_at: Optional[datetime] = None
    last_seen_at: Optional[datetime] = None
    is_online: bool = False
    # Only set on a status update that asked to notify the user
    notification_sent: Optional[bool] = None


class UserListResponse(BaseModel):
    users: list[UserOut]
    # Users matching the search and status, on all pages
    total: int
    # Users matching the search, by status
    counts: dict[str, int]


class UserSession(BaseModel):
    created_at: Optional[datetime] = None
    last_seen_at: Optional[datetime] = None
    status: Optional[str] = None
    ip_address: Optional[str] = None
    user_agent: Optional[str] = None
    ended_reason: Optional[str] = None


class UserDetail(BaseModel):
    user: UserOut
    # Newest first
    sessions: list[UserSession]


class StatusUpdate(BaseModel):
    is_active: bool
    # Email the user that their account is active (ignored when deactivating)
    notify: bool = False


ActivityStatus = Literal["queued", "running", "completed", "failed", "cancelled", "replaced", "other"]
ActivityPhase = Literal["context", "massing", "passive", "active", "other"]


class RunRef(BaseModel):
    """A run nzbd-backend can stop on its own (``app/modules/admin_runs.py`` there)."""

    source: Literal["simulation", "massing", "massing_single"]
    run_id: str = Field(..., pattern=r"^[A-Za-z0-9_-]{1,128}$")


class ActivityItem(BaseModel):
    id: str
    source: str
    user_id: str
    project_id: Optional[str] = None
    project_name: Optional[str] = None
    phase: ActivityPhase
    # What the user started, e.g. "Detailed performance" or "POST /v1/..."
    trigger: str
    # The planner choices behind it, e.g. "Let NashZero suggest → Instant → Energy savings"
    choice: Optional[str] = None
    # The run (item id) that started this one on its own, e.g. Water ticked in a Passive run
    part_of: Optional[str] = None
    status: ActivityStatus
    raw_status: str
    stage: Optional[str] = None
    progress_pct: Optional[float] = None
    error: Optional[str] = None
    started_at: Optional[datetime] = None
    updated_at: Optional[datetime] = None
    finished_at: Optional[datetime] = None
    # A failed run only: the first later run of the same thing that ended with a result
    later_run_id: Optional[str] = None
    # Technical fields for debugging: run ID, model, request ID, worker
    details: dict[str, str] = {}
    # Set while the run can be stopped from here
    stop: Optional[RunRef] = None


class ActivityResponse(BaseModel):
    items: list[ActivityItem]
    # More records matched than were returned
    truncated: bool
    # Record types that could not be read, so an empty list is never mistaken for "no errors"
    unavailable: list[str]


LoginResponse.model_rebuild()
