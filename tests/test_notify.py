import json
import os
import stat

import pytest

import notify


@pytest.fixture(autouse=True)
def fresh_settings(data_dir, monkeypatch):
    monkeypatch.setattr(notify, "FILE", str(data_dir / "notify.json"))
    monkeypatch.setattr(notify, "IS_MAC", False)


HOOK = "https://hooks.slack.com/services/T000/B000/secret"
ALERT = "🔔 *Watch list: San Elijo SB*\nFri, Dec 4 · 2 nights <https://example.com/book|Book> | #21"


def test_off_until_set_up():
    s = notify.settings()
    assert s["channels"] == [] and not notify.ready(s)
    with pytest.raises(RuntimeError, match="off"):
        notify.send("hello")


def test_env_webhook_still_works_without_settings(monkeypatch):
    monkeypatch.setenv("SLACK_WEBHOOK_URL", HOOK)
    assert notify.settings()["channels"] == ["slack"] and notify.webhook() == HOOK


def test_validation():
    with pytest.raises(ValueError, match="hooks.slack.com"):
        notify.save({"slack_webhook": "https://example.com/x"})
    with pytest.raises(ValueError, match="Paste a Slack webhook"):
        notify.save({"channels": ["slack"]})
    with pytest.raises(ValueError, match="Mac"):
        notify.save({"channels": ["imessage"], "imessage_to": "+15555550100"})
    with pytest.raises(ValueError):
        notify.save({"channels": ["carrier-pigeon"]})


def test_imessage_number_is_normalised(monkeypatch):
    monkeypatch.setattr(notify, "IS_MAC", True)
    assert notify.save({"channels": ["imessage"], "imessage_to": "+1 (555) 555-0100"})["imessage_to"] == "+15555550100"
    with pytest.raises(ValueError, match="phone number"):
        notify.save({"imessage_to": "not a number"})


def test_saved_privately_and_webhook_never_returned():
    notify.save({"channels": ["slack"], "slack_webhook": HOOK})
    assert stat.S_IMODE(os.stat(notify.FILE).st_mode) == 0o600
    pub = notify.public()
    assert HOOK not in json.dumps(pub) and pub["slack_saved"] and pub["active"] == ["slack"]


def test_plain():
    assert notify.plain("*Bold* <https://x.com/a|Book> and <https://y.com>") == "Bold Book https://x.com/a and https://y.com"


class Reply:
    def __init__(self, code, text=""):
        self.status_code, self.text = code, text


def test_slack_post_and_errors_hide_the_webhook(monkeypatch):
    sent = []
    monkeypatch.setattr(notify.requests, "post", lambda url, json, timeout: sent.append((url, json)) or Reply(200))
    notify.save({"channels": ["slack"], "slack_webhook": HOOK})
    notify.send(ALERT)
    assert sent == [(HOOK, {"text": ALERT})]

    monkeypatch.setattr(notify.requests, "post", lambda *a, **k: Reply(404, "no_service"))
    with pytest.raises(RuntimeError) as e:
        notify.send(ALERT)
    assert "404" in str(e.value) and "secret" not in str(e.value)

    def down(*a, **k):
        raise notify.requests.ConnectionError(f"cannot reach {HOOK}")
    monkeypatch.setattr(notify.requests, "post", down)
    failed = notify.send_all(ALERT)
    assert "secret" not in failed["slack"] and "ConnectionError" in failed["slack"]


def test_partial_failure_is_not_retried(monkeypatch, capsys):
    """If one option worked, send() doesn't raise, so the alert isn't repeated where it already arrived."""
    s = {**notify.settings(), "channels": ["slack", "macos"]}
    monkeypatch.setattr(notify, "active", lambda s=None: ["slack", "macos"])

    def send_to(channel, text, s):
        if channel == "macos":
            raise RuntimeError("no Mac here")
    monkeypatch.setattr(notify, "send_to", send_to)
    notify.send(ALERT, s)
    assert "macos" in capsys.readouterr().err


# ---------- email ----------
class FakeSMTP:
    sent, logins = [], []

    def __init__(self, host, port, timeout=None, context=None):
        self.host, self.port = host, port

    def __enter__(self):
        return self

    def __exit__(self, *a):
        pass

    def starttls(self, context=None):
        pass

    def login(self, user, password):
        if password != "abcdefghijklmnop":
            raise notify.smtplib.SMTPAuthenticationError(535, b"bad")
        FakeSMTP.logins.append((self.host, self.port, user))

    def send_message(self, msg):
        FakeSMTP.sent.append(msg)


EMAIL = {"channels": ["email"], "email_to": "me@example.com", "email_from": "me@gmail.com",
         "email_password": "abcd efgh ijkl mnop"}


def test_email_validation_and_secret():
    with pytest.raises(ValueError, match="app password"):
        notify.save({**EMAIL, "email_password": ""})
    with pytest.raises(ValueError, match="valid email"):
        notify.save({**EMAIL, "email_to": "nope"})
    s = notify.save(EMAIL)
    assert s["email_password"] == "abcdefghijklmnop"                       # spaces Google shows are dropped
    pub = notify.public()
    assert "abcdefghijklmnop" not in json.dumps(pub) and pub["email_saved"] and pub["active"] == ["email"]


def test_email_send(monkeypatch):
    FakeSMTP.sent.clear(), FakeSMTP.logins.clear()
    monkeypatch.setattr(notify.smtplib, "SMTP_SSL", FakeSMTP)
    notify.save(EMAIL)
    notify.send(ALERT)
    assert FakeSMTP.logins == [("smtp.gmail.com", 465, "me@gmail.com")]
    (msg,) = FakeSMTP.sent
    assert msg["Subject"] == "Watch list: San Elijo SB" and msg["To"] == "me@example.com"
    assert "Book https://example.com/book" in msg.get_content()


def test_email_other_provider_uses_starttls(monkeypatch):
    FakeSMTP.logins.clear()
    monkeypatch.setattr(notify.smtplib, "SMTP", FakeSMTP)
    monkeypatch.setenv("CAMPBOT_SMTP_HOST", "smtp.example.com")
    monkeypatch.setenv("CAMPBOT_SMTP_PORT", "587")
    notify.save(EMAIL)
    notify.send(ALERT)
    assert FakeSMTP.logins == [("smtp.example.com", 587, "me@gmail.com")]


def test_email_wrong_password_message(monkeypatch):
    monkeypatch.setattr(notify.smtplib, "SMTP_SSL", FakeSMTP)
    notify.save({**EMAIL, "email_password": "my-real-password"})
    failed = notify.send_all(ALERT)
    assert "app password" in failed["email"] and "my-real-password" not in failed["email"]


# ---------- webhook ----------
class Post:
    def __init__(self):
        self.calls = []

    def __call__(self, url, timeout=None, **kw):
        self.calls.append((url, kw))
        return Reply(200)


HOOK_URL = "https://example.com/api/webhook/secret-id"


def test_webhook_validation_and_secret():
    with pytest.raises(ValueError, match="webhook URL first"):
        notify.save({"channels": ["webhook"]})
    with pytest.raises(ValueError, match="https://"):
        notify.save({"webhook_url": "ftp://example.com"})
    with pytest.raises(ValueError):
        notify.save({"webhook_format": "xml"})
    notify.save({"channels": ["webhook"], "webhook_url": "http://192.168.4.112:8123/api/webhook/x"})  # local HA
    assert "webhook/x" not in json.dumps(notify.public())


@pytest.mark.parametrize("fmt", ["json", "ntfy", "discord"])
def test_webhook_formats(monkeypatch, fmt):
    post = Post()
    monkeypatch.setattr(notify.requests, "post", post)
    notify.save({"channels": ["webhook"], "webhook_url": HOOK_URL, "webhook_format": fmt})
    notify.send(ALERT)
    ((url, kw),) = post.calls
    assert url == HOOK_URL
    if fmt == "json":
        assert kw["json"] == {"source": "campbot", "title": "Watch list: San Elijo SB",
                              "message": "Fri, Dec 4 · 2 nights Book https://example.com/book | #21",
                              "text": notify.plain(ALERT).strip(), "url": "https://example.com/book"}
    elif fmt == "ntfy":
        assert kw["headers"]["Title"] == "Watch list: San Elijo SB".encode()
        assert kw["headers"]["Click"] == "https://example.com/book"
        assert kw["data"].decode().startswith("Fri, Dec 4")
    else:
        assert kw["json"]["content"].startswith("🔔 Watch list: San Elijo SB")


def test_webhook_errors_hide_the_url(monkeypatch):
    notify.save({"channels": ["webhook"], "webhook_url": HOOK_URL})
    monkeypatch.setattr(notify.requests, "post", lambda *a, **k: Reply(500))
    assert "secret-id" not in notify.send_all(ALERT)["webhook"]

    def down(*a, **k):
        raise notify.requests.ConnectionError(HOOK_URL)
    monkeypatch.setattr(notify.requests, "post", down)
    failed = notify.send_all(ALERT)["webhook"]
    assert "secret-id" not in failed and "didn't answer" in failed
