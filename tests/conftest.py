"""Shared setup: tests never touch your real data/ folder or the network."""
import os
import sys
import tempfile

# Before CampBot's modules are imported: they read these when they load.
os.environ["CAMP_DATA_DIR"] = tempfile.mkdtemp(prefix="campbot-test-")
os.environ.setdefault("CAMP_CONFIG", os.path.join(os.path.dirname(__file__), "..", "config.example.yaml"))
os.environ["CAMPBOT_ENV"] = os.path.join(os.environ["CAMP_DATA_DIR"], "no-env-file")
os.environ.pop("SLACK_WEBHOOK_URL", None)
sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

import pytest  # noqa: E402
import requests  # noqa: E402


@pytest.fixture(autouse=True)
def no_network(monkeypatch):
    """Fail loudly if a test reaches for the real internet."""
    def refuse(*a, **k):
        raise AssertionError("a test tried to use the network")
    monkeypatch.setattr(requests.Session, "request", refuse)


@pytest.fixture
def data_dir(tmp_path, monkeypatch):
    """A fresh, empty data folder for one test."""
    import snapshot
    monkeypatch.setattr(snapshot, "DATA_DIR", str(tmp_path))
    return tmp_path
