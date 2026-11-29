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
