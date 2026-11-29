import statistics
from datetime import date, timedelta

import history

SOON = (date.today() + timedelta(days=10)).isoformat()
LATER = (date.today() + timedelta(days=11)).isoformat()
RANGE = {"start": date.today().isoformat(), "end": (date.today() + timedelta(days=60)).isoformat()}


def entry(*open_nights):
    sites = {}
    for k in open_nights:
        key, night = k.split("|")
        sites.setdefault(key, []).append(night)
    sites.setdefault("A:1", [])
    return {**RANGE, "sites": [{"key": k, "dates": d} for k, d in sites.items()]}


def test_opening_and_booking_are_recorded(tmp_path, monkeypatch):
    monkeypatch.setattr(history, "FILE", str(tmp_path / "history.json"))
    first = entry(f"A:1|{SOON}")
    history.record("Park", None, first, at=1000.0)
    p = history.park("Park")
    assert p["open"][f"A:1|{SOON}"] is None                  # open before we started watching: unknown start
    second = entry(f"A:1|{SOON}", f"A:1|{LATER}")
    history.record("Park", first, second, at=2000.0)
    assert history.fresh(history.park("Park")) == {f"A:1|{LATER}"}
    history.record("Park", second, entry(f"A:1|{SOON}"), at=2000.0 + 3600)  # LATER got booked an hour later
    spans = history.park("Park")["spans"]
    assert spans == [["A:1", LATER, 2000.0, 5600.0]]


def test_speed_needs_enough_samples():
    t = 1_000_000.0
    spans = [["A:1", f"night{h}", t, t + h * 3600] for h in range(1, history.MIN_SAMPLES + 1)]
    assert history.speed({"spans": spans[:-1]}) == {}                     # one short of enough
    hours = list(range(1, history.MIN_SAMPLES + 1))
    assert history.speed({"spans": spans}) == {"A:1": statistics.median(hours)}
    assert history.speed({"spans": [["A:2", "n", None, t]] * 5}) == {}     # unknown start: not counted
