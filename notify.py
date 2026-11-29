"""Where alerts go: any of iMessage (sent by Messages on this Mac), a macOS notification, Slack, email and a webhook.
Set in the dashboard.

Settings live in data/notify.json (only readable by you). Without that file, a SLACK_WEBHOOK_URL in the environment
keeps working as before: watch alerts and the twice-daily digest go to Slack.

Email is sent over SMTP with an app password (Gmail by default: smtp.gmail.com, port 465). Set CAMPBOT_SMTP_HOST and
CAMPBOT_SMTP_PORT to use another provider; port 465 uses SSL, any other port uses STARTTLS.

A webhook posts each alert to a URL: as JSON (Home Assistant, n8n, Zapier, Make, IFTTT and the like), in ntfy's format
(push notifications to the ntfy app) or in Discord's.
"""
import json
import os
import re
import smtplib
import ssl
import subprocess
import sys
from email.message import EmailMessage

import requests

import snapshot

FILE = os.path.join(snapshot.DATA_DIR, "notify.json")
CHANNELS = ("imessage", "macos", "slack", "email", "webhook")
WEBHOOK_FORMATS = ("json", "ntfy", "discord")
EMAIL_RE = r"[^@\s]+@[^@\s]+\.[^@\s]+"
IS_MAC = sys.platform == "darwin"


def _env_webhook() -> str:
    """SLACK_WEBHOOK_URL from the environment, else from the env file run.sh loads (the dashboard doesn't load it)."""
    if os.environ.get("SLACK_WEBHOOK_URL"):
        return os.environ["SLACK_WEBHOOK_URL"].strip()
    path = os.environ.get("CAMPBOT_ENV") or os.path.expanduser("~/.config/camp-bot/env")
    try:
        with open(path) as f:
            for line in f:
                key, _, value = line.strip().partition("=")
                if key.strip().removeprefix("export ").strip() == "SLACK_WEBHOOK_URL":
                    return value.strip().strip("'\"")
    except OSError:
        pass
    return ""


def settings() -> dict:
    try:
        with open(FILE) as f:
            saved = json.load(f)
    except (OSError, ValueError):
        saved = None
    if saved is None:  # never set up in the dashboard: keep the environment's Slack webhook working
        return {"channels": ["slack"] if _env_webhook() else [], "imessage_to": "", "slack_webhook": "", "digest": True,
                "email_to": "", "email_from": "", "email_password": "", "webhook_url": "", "webhook_format": "json"}
    chosen = saved.get("channels")
    if chosen is None:  # saved by the one-choice version
        chosen = [saved["channel"]] if saved.get("channel") in CHANNELS else []
    return {"channels": [c for c in CHANNELS if c in chosen],
            "imessage_to": saved.get("imessage_to", ""), "slack_webhook": saved.get("slack_webhook", ""),
            "digest": bool(saved.get("digest", True)), "email_to": saved.get("email_to", ""),
            "email_from": saved.get("email_from", ""), "email_password": saved.get("email_password", ""),
            "webhook_url": saved.get("webhook_url", ""),
            "webhook_format": saved.get("webhook_format") if saved.get("webhook_format") in WEBHOOK_FORMATS else "json"}


def webhook(s: dict | None = None) -> str:
    return ((s or settings()).get("slack_webhook") or _env_webhook()).strip()


def public(s: dict | None = None) -> dict:
    """Settings for the dashboard; the webhooks and the email password are never sent back."""
    s = s or settings()
    return {"channels": s["channels"], "imessage_to": s["imessage_to"], "digest": s["digest"], "mac": IS_MAC,
            "slack_saved": bool(s.get("slack_webhook")), "slack_from_env": bool(_env_webhook()),
            "email_to": s["email_to"], "email_from": s["email_from"], "email_saved": bool(s.get("email_password")),
            "webhook_saved": bool(s.get("webhook_url")), "webhook_format": s["webhook_format"],
            "active": active(s), "ready": ready(s)}


def _usable(channel: str, s: dict) -> bool:
    return {"imessage": IS_MAC and bool(s["imessage_to"]), "macos": IS_MAC, "slack": bool(webhook(s)),
            "email": bool(s["email_to"] and s["email_from"] and s["email_password"]),
            "webhook": bool(s["webhook_url"])}[channel]


def active(s: dict | None = None) -> list:
    """The chosen channels that can actually send."""
    s = s or settings()
    return [c for c in s["channels"] if _usable(c, s)]


def ready(s: dict | None = None) -> bool:
    return bool(active(s))


def save(new: dict) -> dict:
    s = settings()
    if "channels" in new:
        chosen = new["channels"]
        if not isinstance(chosen, list) or any(c not in CHANNELS for c in chosen):
            raise ValueError("Choose where alerts go.")
        if ({"imessage", "macos"} & set(chosen)) and not IS_MAC:
            raise ValueError("iMessage and notifications need CampBot running on a Mac.")
        s["channels"] = [c for c in CHANNELS if c in chosen]
    if "imessage_to" in new:
        to = str(new["imessage_to"]).strip()
        phone = re.sub(r"[\s().-]", "", to)
        if to and not (re.fullmatch(r"\+?\d{10,15}", phone) or re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", to)):
            raise ValueError("Enter a phone number (with area code) or an Apple ID email.")
        s["imessage_to"] = phone if re.fullmatch(r"\+?\d{10,15}", phone) else to
    if "slack_webhook" in new:
        url = str(new["slack_webhook"]).strip()
        if url and not url.startswith("https://hooks.slack.com/"):
            raise ValueError("A Slack webhook starts with https://hooks.slack.com/")
        s["slack_webhook"] = url
    if "digest" in new:
        s["digest"] = bool(new["digest"])
    for key, what in (("email_to", "the address to send alerts to"), ("email_from", "the address that sends them")):
        if key in new:
            addr = str(new[key]).strip()
            if addr and not re.fullmatch(EMAIL_RE, addr):
                raise ValueError(f"Enter a valid email for {what}.")
            s[key] = addr
    if "webhook_url" in new:
        url = str(new["webhook_url"]).strip()
        if url and not re.fullmatch(r"https?://[^\s/]+\S*", url):
            raise ValueError("A webhook URL starts with https:// (or http:// on your own network).")
        s["webhook_url"] = url
    if "webhook_format" in new:
        if new["webhook_format"] not in WEBHOOK_FORMATS:
            raise ValueError("Choose what the webhook expects.")
        s["webhook_format"] = new["webhook_format"]
    if "email_password" in new:
        s["email_password"] = re.sub(r"\s", "", str(new["email_password"]))  # app passwords are shown with spaces
    if "imessage" in s["channels"] and not s["imessage_to"]:
        raise ValueError("Enter the phone number or Apple ID to send to.")
    if "slack" in s["channels"] and not webhook(s):
        raise ValueError("Paste a Slack webhook first.")
    if "email" in s["channels"]:
        if not s["email_to"] or not s["email_from"]:
            raise ValueError("Enter the email to send alerts to and the email that sends them.")
        if not s["email_password"]:
            raise ValueError("Paste an app password for the sending email first.")
    if "webhook" in s["channels"] and not s["webhook_url"]:
        raise ValueError("Paste the webhook URL first.")
    os.makedirs(snapshot.DATA_DIR, exist_ok=True)
    fd = os.open(FILE + ".tmp", os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)  # it may hold webhooks or a password
    with os.fdopen(fd, "w") as f:
        json.dump(s, f, indent=1)
    os.replace(FILE + ".tmp", FILE)
    return s


# ---------- sending ----------
def plain(text: str) -> str:
    """Slack formatting to plain text: <url|label> -> "label url", *bold* -> bold."""
    text = re.sub(r"<(https?://[^|>]+)\|([^>]+)>", r"\2 \1", text)
    text = re.sub(r"<(https?://[^>]+)>", r"\1", text)
    return re.sub(r"\*([^*\n]+)\*", r"\1", text)


_IMESSAGE = """on run argv
  tell application "Messages"
    set svc to 1st account whose service type = iMessage
    send (item 1 of argv) to participant (item 2 of argv) of svc
  end tell
end run"""

_NOTE = """on run argv
  display notification (item 2 of argv) with title (item 1 of argv)
end run"""


def _osascript(script: str, *args: str):
    done = subprocess.run(["osascript", "-e", script, *args], capture_output=True, text=True, timeout=60)
    if done.returncode:
        err = done.stderr.strip()
        if "-1743" in err or "Not authorized" in err:
            raise RuntimeError("macOS blocked it. Allow CampBot's Python to control Messages in System Settings → "
                               "Privacy & Security → Automation, then try again.")
        if "-1728" in err or "account" in err.lower():
            raise RuntimeError("Messages isn't signed in to iMessage on this Mac.")
        raise RuntimeError(err or "osascript failed")


def send_to(channel: str, text: str, s: dict):
    if channel == "imessage":
        _osascript(_IMESSAGE, plain(text), s["imessage_to"])
    elif channel == "macos":
        lines = plain(text).splitlines()
        _osascript(_NOTE, lines[0][:120] if lines else "CampBot", " · ".join(lines[1:])[:240] or "Something opened")
    elif channel == "slack":
        slack_post(webhook(s), text)
    elif channel == "email":
        email_send(text, s)
    elif channel == "webhook":
        webhook_post(text, s)


def slack_post(url: str, text: str):
    """Post to a Slack webhook. Errors never include the webhook: it is a secret, and errors end up in logs."""
    try:
        r = requests.post(url, json={"text": text}, timeout=30)
    except requests.RequestException as e:
        raise RuntimeError(f"Slack didn't answer ({type(e).__name__})") from None
    if r.status_code >= 300:
        raise RuntimeError(f"Slack refused the message ({r.status_code} {r.text[:60].strip()})")


def email_send(text: str, s: dict):
    """Email the alert. Errors never include the password."""
    body = plain(text)
    first = body.splitlines()[0].strip() if body.strip() else "CampBot"
    msg = EmailMessage()
    msg["Subject"] = first.lstrip("🔔 ").strip()[:120] or "CampBot alert"
    msg["From"] = f"CampBot <{s['email_from']}>"
    msg["To"] = s["email_to"]
    msg.set_content(body)
    host = os.environ.get("CAMPBOT_SMTP_HOST", "smtp.gmail.com")
    port = int(os.environ.get("CAMPBOT_SMTP_PORT", "465"))
    ctx = ssl.create_default_context()
    try:
        if port == 465:
            server = smtplib.SMTP_SSL(host, port, timeout=30, context=ctx)
        else:
            server = smtplib.SMTP(host, port, timeout=30)
            server.starttls(context=ctx)
        with server:
            server.login(s["email_from"], s["email_password"])
            server.send_message(msg)
    except smtplib.SMTPAuthenticationError:
        raise RuntimeError("The email server refused the login. For Gmail, use an app password "
                           "(Google Account → Security → App passwords), not your normal password.") from None
    except (smtplib.SMTPException, OSError) as e:
        raise RuntimeError(f"Email didn't send ({type(e).__name__})") from None


def alert_parts(text: str) -> dict:
    """An alert as title, message (the rest), the full plain text, and its first link."""
    body = plain(text).strip()
    lines = body.splitlines()
    title = (lines[0].replace("🔔", "").strip() if lines else "") or "CampBot"
    link = re.search(r"<(https?://[^|>]+)", text) or re.search(r"https?://\S+", body)
    return {"title": title, "message": "\n".join(lines[1:]).strip() or title, "text": body,
            "url": (link.group(1) if link.lastindex else link.group(0)) if link else ""}


def webhook_post(text: str, s: dict):
    """POST the alert to the webhook URL in the chosen format. Errors never include the URL: it can be a secret."""
    parts, fmt = alert_parts(text), s["webhook_format"]
    if fmt == "ntfy":  # https://docs.ntfy.sh/publish/ : the body is the message, the rest goes in headers
        headers = {"Title": parts["title"].encode("utf-8"), "Tags": "camping", "Priority": "high"}
        if parts["url"]:
            headers["Click"] = parts["url"]
        kwargs = {"data": parts["message"].encode("utf-8"), "headers": headers}
    elif fmt == "discord":
        kwargs = {"json": {"content": parts["text"][:2000], "username": "CampBot"}}
    else:
        kwargs = {"json": {"source": "campbot", **parts}}
    try:
        r = requests.post(s["webhook_url"], timeout=30, **kwargs)
    except requests.RequestException as e:
        raise RuntimeError(f"The webhook didn't answer ({type(e).__name__})") from None
    if r.status_code >= 300:
        raise RuntimeError(f"The webhook refused the message ({r.status_code})")


def send_all(text: str, s: dict | None = None) -> dict:
    """Send to every chosen channel; {channel: error message} for the ones that failed."""
    s = s or settings()
    failed = {}
    for channel in active(s):
        try:
            send_to(channel, text, s)
        except Exception as e:
            failed[channel] = str(e) or type(e).__name__
    return failed


def send(text: str, s: dict | None = None):
    """Send one alert everywhere chosen. Raises only if it reached none of them, so the alert is tried again later
    (a partial failure isn't retried: that would repeat it where it did arrive)."""
    s = s or settings()
    channels = active(s)
    if not channels:
        raise RuntimeError("Alerts are off.")
    failed = send_all(text, s)
    for channel, err in failed.items():
        print(f"WARNING alert not sent by {channel}: {err}", file=sys.stderr)
    if len(failed) == len(channels):
        raise RuntimeError("; ".join(f"{c}: {e}" for c, e in failed.items()))


def digest_webhook() -> str:
    """The Slack webhook for the twice-daily digest, if it is wanted."""
    s = settings()
    return webhook(s) if s["digest"] else ""
