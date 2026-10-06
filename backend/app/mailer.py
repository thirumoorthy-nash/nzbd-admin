import asyncio
import logging
import smtplib
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText
from html import escape

from app.config import settings

logger = logging.getLogger(__name__)


def _send_html_email(to_email: str, subject: str, html_content: str) -> None:
    # Mirrors nzbd-backend's send_html_email (STARTTLS + login)
    msg = MIMEMultipart("alternative")
    msg["Subject"] = subject
    msg["From"] = settings.SMTP_FROM_EMAIL
    msg["To"] = to_email
    msg.attach(MIMEText(html_content, "html"))
    with smtplib.SMTP(settings.SMTP_SERVER, settings.SMTP_PORT, timeout=30) as server:
        server.starttls()
        server.login(settings.SMTP_USERNAME, settings.SMTP_PASSWORD)
        server.sendmail(settings.SMTP_FROM_EMAIL, to_email, msg.as_string())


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
