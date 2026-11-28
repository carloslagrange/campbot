"""When site-nights open and get booked, learned by comparing each new snapshot of a park with the last one.

Kept in data/history.json, per park:
  open   {"<site key>|<night>": first seen open (epoch seconds), or null if it was already open the first time}
  spans  [[site key, night, opened_at or null, closed_at], ...]  one per opening that was later booked
  seen   when the park was last recorded

Snapshots come from the twice-daily check and the dashboard's Refresh, so times are only as fine as those fetches.
"""
import contextlib
import fcntl
import json
import os
import statistics
import time
from datetime import date

import snapshot

FILE = os.path.join(snapshot.DATA_DIR, "history.json")
KEEP_DAYS = 120
MIN_SAMPLES = 3


def _read() -> dict:
    try:
        with open(FILE) as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


@contextlib.contextmanager
def _locked():
    """The check and the dashboard can both record; they take turns."""
    os.makedirs(snapshot.DATA_DIR, exist_ok=True)
    with open(FILE + ".lock", "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        data = _read()
        yield data
        with open(FILE + ".tmp", "w") as f:
            json.dump(data, f, separators=(",", ":"))
        os.replace(FILE + ".tmp", FILE)


def _open_nights(entry: dict) -> set:
    return {f"{s['key']}|{d}" for s in entry.get("sites") or [] for d in s["dates"]}


def record(name: str, old: dict | None, new: dict, at: float | None = None):
    """Note what opened and what was booked between the park's previous entry and this one."""
    at = at or time.time()
    today = date.today().isoformat()
    now_open = _open_nights(new)
    with _locked() as data:
        park = data.setdefault(name, {"open": {}, "spans": []})
        first = not park.get("seen") or not old
        if first:
            # Nothing to compare with: what is open now has no known start.
            park["open"] = {k: park["open"].get(k) for k in now_open}
        else:
            # Only nights both fetches covered, and sites still listed, can be said to have been booked
            # (a night can leave the window, or a section can fail to load, without anyone booking it).
            lo, hi = max(old["start"], new["start"]), min(old["end"], new["end"])
            listed = {s["key"] for s in new.get("sites") or []}
            for k, opened in list(park["open"].items()):
                if k in now_open:
                    continue
                key, night = k.rsplit("|", 1)
                if lo <= night < hi and key in listed and night >= today:
                    park["spans"].append([key, night, opened, at])
                del park["open"][k]
            for k in now_open:
                park["open"].setdefault(k, at)
        park["seen"] = at
        park["first"] = park.get("first") or at
        cutoff = at - KEEP_DAYS * 86400
        park["spans"] = [s for s in park["spans"] if s[3] >= cutoff]
        park["open"] = {k: v for k, v in park["open"].items() if k.rsplit("|", 1)[1] >= today}


def park(name: str) -> dict:
    return _read().get(name) or {"open": {}, "spans": []}


def speed(p: dict) -> dict:
    """{site key: median hours an opening stayed open before someone booked it}, from sites with enough samples."""
    hours = {}
    for key, _night, opened, closed in p.get("spans") or []:
        if opened:
            hours.setdefault(key, []).append((closed - opened) / 3600)
    return {k: statistics.median(v) for k, v in hours.items() if len(v) >= MIN_SAMPLES}


def fresh(p: dict) -> set:
    """Site-nights first seen open at the park's latest fetch."""
    seen = p.get("seen")
    return {k for k, v in (p.get("open") or {}).items() if seen and v == seen}


def learning_days(p: dict) -> float:
    return (time.time() - p["first"]) / 86400 if p.get("first") else 0.0

