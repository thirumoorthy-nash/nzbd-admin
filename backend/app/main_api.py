"""Client for the main nzbd-backend's admin APIs: invoices, and stopping a run (service-to-service).

All credit and invoice logic lives in nzbd-backend; this portal never writes the
payment or wallet collections itself. stdlib urllib keeps the dependency list unchanged.
"""

import asyncio
import json
import logging
import urllib.error
import urllib.parse
import urllib.request
from typing import Any

from fastapi import HTTPException, status

from app.config import settings

logger = logging.getLogger(__name__)

_PREFIX = "/api/v1/payments/admin-billing"
RUNS_PREFIX = "/api/v1/admin/runs"
_TIMEOUT_S = 30


class MainApiResponse:
    def __init__(self, status_code: int, body: bytes, headers: dict[str, str]):
        self.status_code = status_code
        self.body = body
        self.headers = headers

    def json(self) -> Any:
        return json.loads(self.body or b"null")


def _request(
    method: str, path: str, payload: Any = None, params: dict[str, Any] | None = None, prefix: str = _PREFIX
) -> MainApiResponse:
    url = f"{settings.MAIN_API_BASE_URL}{prefix}{path}"
    clean = {k: v for k, v in (params or {}).items() if v not in (None, "")}
    if clean:
        url = f"{url}?{urllib.parse.urlencode(clean)}"
    data = json.dumps(payload).encode() if payload is not None else None
    req = urllib.request.Request(url, data=data, method=method)
    req.add_header("X-Admin-Service-Key", settings.MAIN_API_SERVICE_KEY)
    req.add_header("Accept", "application/json, application/pdf")
    if data is not None:
        req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=_TIMEOUT_S) as resp:
            return MainApiResponse(resp.status, resp.read(), dict(resp.headers))
    except urllib.error.HTTPError as exc:
        return MainApiResponse(exc.code, exc.read(), dict(exc.headers or {}))


def _detail(resp: MainApiResponse) -> Any:
    try:
        body = resp.json()
    except ValueError:
        return None
    return body.get("detail") if isinstance(body, dict) else None


async def call(
    method: str, path: str, payload: Any = None, params: dict[str, Any] | None = None, prefix: str = _PREFIX
) -> MainApiResponse:
    """Call the main API; non-2xx answers are re-raised as HTTPException with the same detail."""
    if not settings.MAIN_API_SERVICE_KEY:
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="The NZBD API is not configured: set MAIN_API_BASE_URL and MAIN_API_SERVICE_KEY in the admin backend .env",
        )
    try:
        resp = await asyncio.to_thread(_request, method, path, payload, params, prefix)
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        logger.error("Main API %s %s failed: %s", method, path, exc)
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, detail="Cannot reach the NZBD API server")

    if 200 <= resp.status_code < 300:
        return resp
    detail = _detail(resp)
    # 401 = keys differ; 404 on /catalog = key unset on the API (routes disabled).
    # Never surface 401/403 to the SPA: its interceptor would treat that as an
    # expired admin session and sign the admin out.
    if resp.status_code == 401 or (resp.status_code == 404 and path == "/catalog"):
        logger.error("Main API rejected the admin service key (%s %s → %s)", method, path, resp.status_code)
        raise HTTPException(
            status.HTTP_502_BAD_GATEWAY,
            detail="The NZBD API rejected the admin service key (check PAYMENTS_ADMIN_SERVICE_KEY / MAIN_API_SERVICE_KEY)",
        )
    code = resp.status_code if resp.status_code < 500 and resp.status_code != 403 else status.HTTP_502_BAD_GATEWAY
    if resp.status_code == 422 and isinstance(detail, list):
        detail = "; ".join(str(e.get("msg", e)).removeprefix("Value error, ") for e in detail if isinstance(e, dict))
    raise HTTPException(code, detail=detail or f"NZBD API error ({resp.status_code})")
