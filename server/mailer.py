import os
import smtplib
import ssl
from email.message import EmailMessage


def mailer_from_env():
    host = os.environ.get("SYNC_SMTP_HOST")
    port = os.environ.get("SYNC_SMTP_PORT")
    sender = os.environ.get("SYNC_SMTP_FROM")
    mode = os.environ.get("SYNC_SMTP_ENCRYPTION")
    username = os.environ.get("SYNC_SMTP_USERNAME")
    password = os.environ.get("SYNC_SMTP_PASSWORD")
    if not host or not port or not sender or mode not in ("ssl", "starttls", "none"):
        return None
    if mode == "none" and host != "localhost":
        return None
    if len(port) > 5 or not port.isascii() or not port.isdecimal() or not 1 <= int(port) <= 65535:
        return None
    if bool(username) != bool(password):
        return None
    port = int(port)

    def send(recipient, subject, body):
        message = EmailMessage()
        message["From"] = sender
        message["To"] = recipient
        message["Subject"] = subject
        message.set_content(body)
        if mode == "ssl":
            smtp = smtplib.SMTP_SSL(host, port, timeout=10, context=ssl.create_default_context())
        else:
            smtp = smtplib.SMTP(host, port, timeout=10)
        with smtp:
            if mode == "starttls":
                smtp.starttls(context=ssl.create_default_context())
            if username:
                smtp.login(username, password)
            smtp.send_message(message)

    return send


def deliver(mailer, recipient, subject, body):
    if mailer is None:
        return False
    try:
        mailer(recipient, subject, body)
    except (OSError, ValueError):
        return False
    return True
