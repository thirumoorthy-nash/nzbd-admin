"""Invoice management: create, send, record bank payment (grants credits), cancel.

Every call is forwarded to nzbd-backend's admin-billing API, which owns orders, invoice
numbering, PDFs and the wallet. This router authenticates the admin and records who acted.
"""

import re
from datetime import date
from typing import Any, Literal, Optional

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import Response
from pydantic import BaseModel, Field

from app import main_api
from app.admin_audit import AuditAttempt, audit_action, safe_target
from app.mailer import send_invoice_email
from app.permissions import require

router = APIRouter(prefix="/api/admin/invoices", tags=["invoices"])


def _actor(admin: dict[str, Any]) -> str:
    return str(admin.get("username") or admin.get("email") or admin.get("_id"))


def _quote(order_id: str) -> str:
    # order ids are ord_<hex>; refuse anything that could alter the upstream path
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", order_id):
        from fastapi import HTTPException, status

        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Invoice not found")
    return order_id


class SendBody(BaseModel):
    # Defaults to the customer's account email
    to_email: Optional[str] = Field(default=None, max_length=320, pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
    message: Optional[str] = Field(default=None, max_length=2000)


class MarkPaidBody(BaseModel):
    payment_reference: str = Field(..., min_length=3, max_length=120)
    paid_on: date
    amount_received: float = Field(..., gt=0)
    transfer_mode: Literal["neft", "rtgs", "imps", "upi", "wire", "cheque", "other"] = "neft"
    note: Optional[str] = Field(default=None, max_length=1000)
    accept_amount_mismatch: bool = False
    # Email the paid invoice / receipt to the customer afterwards
    notify: bool = True


class CancelBody(BaseModel):
    reason: str = Field(..., min_length=3, max_length=500)


@router.get("/catalog")
async def catalog(_: dict[str, Any] = Depends(require("invoices.read"))):
    return (await main_api.call("GET", "/catalog")).json()


@router.get("")
async def list_invoices(
    status_filter: Optional[str] = Query(default=None, alias="status", max_length=20),
    user_id: Optional[str] = Query(default=None, max_length=100),
    q: Optional[str] = Query(default=None, max_length=120),
    _: dict[str, Any] = Depends(require("invoices.read")),
):
    params = {"status": status_filter, "user_id": user_id, "q": q, "limit": 500}
    return (await main_api.call("GET", "/invoices", params=params)).json()


@router.post("/preview")
async def preview(body: dict[str, Any], _: dict[str, Any] = Depends(require("invoices.read"))):
    # Shape is validated by the main API (single source of truth for pricing rules)
    return (await main_api.call("POST", "/invoices/preview", payload=body)).json()


@router.post("", status_code=201)
async def create(body: dict[str, Any], request: Request, admin: dict[str, Any] = Depends(require("invoices.write"))):
    async with audit_action(request, admin, "invoice.create") as audit:
        payload = {**body, "created_by": _actor(admin)}
        result = (await main_api.call("POST", "/invoices", payload=payload)).json()
        audit.target = safe_target((result.get("invoice") or result).get("order_id"))
        return result


@router.get("/{order_id}")
async def get_invoice(order_id: str, _: dict[str, Any] = Depends(require("invoices.read"))):
    return (await main_api.call("GET", f"/invoices/{_quote(order_id)}")).json()


async def _pdf(order_id: str) -> tuple[bytes, str]:
    resp = await main_api.call("GET", f"/invoices/{_quote(order_id)}/pdf")
    disposition = resp.headers.get("content-disposition") or resp.headers.get("Content-Disposition") or ""
    match = re.search(r'filename="([^"]+)"', disposition)
    return resp.body, match.group(1) if match else f"NASHZERO-{order_id}.pdf"


@router.get("/{order_id}/pdf")
async def invoice_pdf(order_id: str, _: dict[str, Any] = Depends(require("invoices.read"))):
    pdf, filename = await _pdf(order_id)
    return Response(
        content=pdf,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="{filename}"', "Cache-Control": "no-store"},
    )


async def _email(order_id: str, invoice: dict[str, Any], to_email: str, kind: str, actor: str, message: str | None, audit: AuditAttempt):
    pdf, filename = await _pdf(order_id)
    sent = await send_invoice_email(to_email, invoice, kind, pdf, filename, message)
    if sent:
        audit.result = "partial"
        resp = await main_api.call(
            "POST",
            f"/invoices/{_quote(order_id)}/sent",
            payload={"sent_to": to_email, "sent_by": actor, "kind": kind},
        )
        invoice = resp.json()
        audit.result = "succeeded"
    return invoice, sent


@router.post("/{order_id}/send")
async def send(order_id: str, body: SendBody, request: Request, admin: dict[str, Any] = Depends(require("invoices.write"))):
    """Email the proforma (unpaid) or the invoice / receipt (paid) with the PDF attached."""
    async with audit_action(request, admin, "invoice.send", _quote(order_id)) as audit:
        invoice = (await main_api.call("GET", f"/invoices/{_quote(order_id)}")).json()
        to_email = str(body.to_email or invoice["customer"].get("email") or "")
        if not to_email:
            from fastapi import HTTPException, status

            raise HTTPException(status.HTTP_400_BAD_REQUEST, detail="The customer has no email address; enter one")
        kind = "invoice" if invoice["status"] == "paid" else "proforma"
        invoice, sent = await _email(order_id, invoice, to_email, kind, _actor(admin), body.message, audit)
        if not sent:
            audit.result = "failed"
        return {"invoice": invoice, "email_sent": sent, "sent_to": to_email}


@router.post("/{order_id}/mark-paid")
async def mark_paid(order_id: str, body: MarkPaidBody, request: Request, admin: dict[str, Any] = Depends(require("invoices.write"))):
    """Record the customer's bank payment. The main API grants the invoice's credits once."""
    async with audit_action(request, admin, "invoice.mark_paid", _quote(order_id)) as audit:
        actor = _actor(admin)
        payload = body.model_dump(mode="json", exclude={"notify"})
        result = (
            await main_api.call("POST", f"/invoices/{_quote(order_id)}/mark-paid", payload={**payload, "recorded_by": actor})
        ).json()
        invoice = result["invoice"]
        email_sent: Optional[bool] = None
        email = invoice["customer"].get("email")
        if body.notify and result.get("credits_granted_now") and email:
            audit.result = "partial"
            invoice, email_sent = await _email(order_id, invoice, email, "invoice", actor, None, audit)
        return {"invoice": invoice, "credits_granted_now": result.get("credits_granted_now"), "email_sent": email_sent}


@router.post("/{order_id}/cancel")
async def cancel(order_id: str, body: CancelBody, request: Request, admin: dict[str, Any] = Depends(require("invoices.write"))):
    async with audit_action(request, admin, "invoice.cancel", _quote(order_id)):
        payload = {"reason": body.reason, "cancelled_by": _actor(admin)}
        return (await main_api.call("POST", f"/invoices/{_quote(order_id)}/cancel", payload=payload)).json()
