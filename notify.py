"""Where alerts go: any of iMessage (sent by Messages on this Mac), a macOS notification and Slack. Set in the dashboard.

Settings live in data/notify.json (only readable by you). Without that file, a SLACK_WEBHOOK_URL in the environment
keeps working as before: watch alerts and the twice-daily digest go to Slack.
"""
import json
import os
import re
import subprocess
import sys

import requests

import snapshot

FILE = os.path.join(snapshot.DATA_DIR, "notify.json")
CHANNELS = ("imessage", "macos", "slack")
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
        return {"channels": ["slack"] if _env_webhook() else [], "imessage_to": "", "slack_webhook": "", "digest": True}
    chosen = saved.get("channels")
    if chosen is None:  # saved by the one-choice version
        chosen = [saved["channel"]] if saved.get("channel") in CHANNELS else []
    return {"channels": [c for c in CHANNELS if c in chosen],
            "imessage_to": saved.get("imessage_to", ""), "slack_webhook": saved.get("slack_webhook", ""),
            "digest": bool(saved.get("digest", True))}


def webhook(s: dict | None = None) -> str:
    return ((s or settings()).get("slack_webhook") or _env_webhook()).strip()


def public(s: dict | None = None) -> dict:
    """Settings for the dashboard; the webhook itself is never sent back."""
    s = s or settings()
    return {"channels": s["channels"], "imessage_to": s["imessage_to"], "digest": s["digest"], "mac": IS_MAC,
            "slack_saved": bool(s.get("slack_webhook")), "slack_from_env": bool(_env_webhook()),
            "active": active(s), "ready": ready(s)}


def _usable(channel: str, s: dict) -> bool:
    return {"imessage": IS_MAC and bool(s["imessage_to"]), "macos": IS_MAC, "slack": bool(webhook(s))}[channel]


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
    if "imessage" in s["channels"] and not s["imessage_to"]:
        raise ValueError("Enter the phone number or Apple ID to send to.")
    if "slack" in s["channels"] and not webhook(s):
        raise ValueError("Paste a Slack webhook first.")
    os.makedirs(snapshot.DATA_DIR, exist_ok=True)
    fd = os.open(FILE + ".tmp", os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)  # it may hold the webhook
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


def slack_post(url: str, text: str):
    """Post to a Slack webhook. Errors never include the webhook: it is a secret, and errors end up in logs."""
    try:
        r = requests.post(url, json={"text": text}, timeout=30)
    except requests.RequestException as e:
        raise RuntimeError(f"Slack didn't answer ({type(e).__name__})") from None
    if r.status_code >= 300:
        raise RuntimeError(f"Slack refused the message ({r.status_code} {r.text[:60].strip()})")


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
