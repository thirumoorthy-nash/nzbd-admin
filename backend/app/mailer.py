import asyncio
import logging
import smtplib
import ssl
from email.mime.application import MIMEApplication
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText
from html import escape

from app.config import settings

logger = logging.getLogger(__name__)


def _send_html_email(to_email: str | list[str], subject: str, html_content: str) -> None:
    # Mirrors nzbd-backend's send_html_email (STARTTLS + login)
    msg = MIMEMultipart("alternative")
    msg["Subject"] = subject
    msg["From"] = settings.SMTP_FROM_EMAIL
    msg["To"] = to_email if isinstance(to_email, str) else "undisclosed-recipients:;"
    msg.attach(MIMEText(html_content, "html"))
    with smtplib.SMTP(settings.SMTP_SERVER, settings.SMTP_PORT, timeout=30) as server:
        server.starttls(context=ssl.create_default_context())
        server.login(settings.SMTP_USERNAME, settings.SMTP_PASSWORD)
        refused = server.sendmail(settings.SMTP_FROM_EMAIL, to_email, msg.as_string())
        if refused:
            logger.warning("SMTP rejected %d recipient(s)", len(refused))


def _activation_email(name: str, login_url: str) -> str:
    name = escape(name)
    login_url = escape(login_url, quote=True)
    return f"""
    <html>
    <body style="font-family: Arial, sans-serif; color: #1a1a1a;">
        <h3>Hi {name},</h3>
        <p>Good news! Your NashZero account has been activated.</p>
        <p>You can now sign in and start using the platform:</p>
        <a href="{login_url}" style="background-color: #4d99cc; color: white; padding: 14px 20px; text-decoration: none; border-radius: 4px; display: inline-block;">Sign In</a>
        <p>Or copy and paste this link in your browser:</p>
        <p>{login_url}</p>
        <p>If you have any questions, just reply to this email.</p>
        <p>Regards,<br/>The NashZero Team</p>
    </body>
    </html>
    """


async def send_activation_email(to_email: str, name: str) -> bool:
    """Tell a user their account is active. Returns False instead of raising on failure."""
    if not settings.SMTP_USERNAME or not settings.SMTP_PASSWORD:
        logger.warning("SMTP credentials not configured; skipping activation email")
        return False
    html = _activation_email(name, f"{settings.FRONTEND_URL}/login")
    try:
        # smtplib is blocking, keep it off the event loop
        await asyncio.to_thread(
            _send_html_email, to_email, "Your NashZero account is now active", html
        )
        return True
    except Exception:
        logger.exception("Failed to send activation email to %s", to_email)
        return False


def _send_email_with_pdf(
    to_email: str, cc: list[str], subject: str, html_content: str, pdf: bytes, filename: str
) -> None:
    msg = MIMEMultipart("mixed")
    msg["Subject"] = subject
    msg["From"] = settings.SMTP_FROM_EMAIL
    msg["To"] = to_email
    if cc:
        msg["Cc"] = ", ".join(cc)
    msg.attach(MIMEText(html_content, "html"))
    part = MIMEApplication(pdf, _subtype="pdf")
    part.add_header("Content-Disposition", "attachment", filename=filename)
    msg.attach(part)
    with smtplib.SMTP(settings.SMTP_SERVER, settings.SMTP_PORT, timeout=30) as server:
        server.starttls()
        server.login(settings.SMTP_USERNAME, settings.SMTP_PASSWORD)
        server.sendmail(settings.SMTP_FROM_EMAIL, [to_email, *cc], msg.as_string())


def _money(currency: str, amount: float) -> str:
    symbol = "\u20b9" if currency == "INR" else "$"
    return f"{symbol}{amount:,.2f}"


def _invoice_email(invoice: dict, kind: str, message: str | None) -> tuple[str, str]:
    name = escape(invoice["customer"]["name"])
    total = escape(_money(invoice["currency"], float(invoice["total"])))
    label = escape(invoice["label"])
    extra = f"<p>{escape(message).replace(chr(10), '<br/>')}</p>" if message else ""
    billing_url = escape(f"{settings.FRONTEND_URL}/billing", quote=True)
    if kind == "invoice":
        subject = f"Payment received - NashZero invoice {invoice.get('invoice_number') or invoice['order_id']}"
        body = f"""
        <p>Thank you, we have received your payment of <strong>{total}</strong> for <strong>{label}</strong>.</p>
        <p><strong>{float(invoice['credits']):,.0f} credits</strong> have been added to your NashZero wallet.
        Your invoice is attached.</p>"""
    else:
        due = f" by <strong>{escape(str(invoice['due_date']))}</strong>" if invoice.get("due_date") else ""
        subject = f"NashZero proforma invoice - {invoice['label']}"
        body = f"""
        <p>Please find attached the proforma invoice for <strong>{label}</strong>, amount due <strong>{total}</strong>.</p>
        <p>Kindly pay by bank transfer{due} using the bank details in the invoice, and quote the reference
        <strong>{escape(invoice['reference'])}</strong>. Reply to this email with the payment details
        (UTR / transaction reference) once paid, and we will add
        <strong>{float(invoice['credits']):,.0f} credits</strong> to your account.</p>"""
    html = f"""
    <html>
    <body style="font-family: Arial, sans-serif; color: #1a1a1a;">
        <h3>Hi {name},</h3>
        {body}
        {extra}
        <p>You can also download it any time from <a href="{billing_url}">Billing</a> in NashZero.</p>
        <p>Regards,<br/>The NashZero Team</p>
    </body>
    </html>
    """
    return subject, html


async def send_invoice_email(
    to_email: str, invoice: dict, kind: str, pdf: bytes, filename: str, message: str | None = None
) -> bool:
    """Email a proforma (kind="proforma") or paid invoice (kind="invoice"). False on failure."""
    if not settings.SMTP_USERNAME or not settings.SMTP_PASSWORD:
        logger.warning("SMTP credentials not configured; skipping invoice email")
        return False
    subject, html = _invoice_email(invoice, kind, message)
    try:
        await asyncio.to_thread(
            _send_email_with_pdf, to_email, settings.INVOICE_EMAIL_CC, subject, html, pdf, filename
        )
        return True
    except Exception:
        logger.exception("Failed to send %s email for %s to %s", kind, invoice.get("order_id"), to_email)
        return False


async def send_server_alert(recipients: list[str], lines: list[str]) -> bool:
    """Whether SMTP accepted the email. The caller retries."""
    if not settings.SMTP_USERNAME or not settings.SMTP_PASSWORD or not settings.SMTP_FROM_EMAIL:
        logger.warning("Server alert delivery skipped because SMTP credentials are unavailable")
        return False
    items = "".join(f"<li>{escape(line)}</li>" for line in lines)
    try:
        await asyncio.to_thread(
            _send_html_email, recipients, "NZBD server alert", f"<ul>{items}</ul>",
        )
        return True
    except Exception as error:
        # SMTP exceptions can contain the message or recipient. Record the class only.
        logger.warning("Server alert delivery failed (%s)", type(error).__name__)
        return False
