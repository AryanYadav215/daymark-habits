"""Email address validation and delivery for account confirmation codes."""

from email.message import EmailMessage
import re
from smtplib import SMTP_SSL
from ssl import create_default_context


LOCAL_PART = re.compile(r"[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}")
DOMAIN_LABEL = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")


def email_address(value):
    if not isinstance(value, str) or len(value) > 320:
        return None
    local, _, domain = value.strip().rpartition("@")
    if not LOCAL_PART.fullmatch(local) or ".." in local or local.startswith(".") or local.endswith("."):
        return None
    try:
        domain = domain.encode("idna").decode("ascii").lower()
    except UnicodeError:
        return None
    if "." not in domain or not all(DOMAIN_LABEL.fullmatch(label) for label in domain.split(".")):
        return None
    address = local + "@" + domain
    return address if len(address) <= 254 else None


class EmailDelivery:
    def __init__(self, host, port, sender, password):
        self.host = host
        self.port = port
        self.sender = sender
        self.password = password

    def __call__(self, recipient, code):
        message = EmailMessage()
        message["From"] = self.sender
        message["To"] = recipient
        message["Subject"] = "Your Daymark confirmation code"
        message.set_content(f"Your Daymark confirmation code is {code}. It expires in 10 minutes.\n\n"
                            "If you did not request it, you can ignore this message.")
        with SMTP_SSL(self.host, self.port, timeout=5, context=create_default_context()) as smtp:
            smtp.login(self.sender, self.password)
            smtp.send_message(message)
