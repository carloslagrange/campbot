from datetime import date, datetime

import watches

FRI = date(2026, 12, 4)


def test_in_hours():
    day = {"all_day": False, "start": "07:00", "end": "22:00"}
    assert watches.in_hours(day, datetime(2026, 12, 4, 7, 0))
    assert not watches.in_hours(day, datetime(2026, 12, 4, 22, 0))
    overnight = {"all_day": False, "start": "22:00", "end": "06:00"}
    assert watches.in_hours(overnight, datetime(2026, 12, 4, 23, 30))
    assert watches.in_hours(overnight, datetime(2026, 12, 4, 5, 59))
    assert not watches.in_hours(overnight, datetime(2026, 12, 4, 12, 0))
    assert watches.in_hours({"all_day": True}, datetime(2026, 12, 4, 3, 0))


def test_due():
    s = {"dated_minutes": 15, "any_minutes": 60}
    dated = {"checkin": "2026-12-04", "checked_at": 1000.0}
    assert watches.due({**dated, "checked_at": None}, s, 1000.0)       # never checked
    assert not watches.due(dated, s, 1000.0 + 10 * 60)
    assert watches.due(dated, s, 1000.0 + 14 * 60 + 30)                # a little early is fine
    anyday = {"checkin": "", "checked_at": 1000.0}
    assert not watches.due(anyday, s, 1000.0 + 30 * 60)
    assert watches.due(anyday, s, 1000.0 + 60 * 60)


def test_runs_finds_each_open_stretch():
    free = {date(2026, 12, d) for d in (4, 5, 6, 9, 12)}
    assert list(watches._runs(free, date(2026, 12, 1), date(2026, 12, 12))) == [
        (date(2026, 12, 4), 3), (date(2026, 12, 9), 1), (date(2026, 12, 12), 1)]
    assert list(watches._runs(free, date(2026, 12, 5), date(2026, 12, 5))) == [(date(2026, 12, 5), 1)]


def test_is_new():
    found = {"key": "Loop A:12", "date": "2026-12-04", "nights": 2}
    dated = {"checkin": "2026-12-04"}
    assert watches.is_new(dated, found, {"Loop A:12"})
    assert not watches.is_new(dated, found, {"Loop A:13"})
    ranged = {"checkin": "2026-12-04", "until": "2026-12-20"}
    assert watches.is_new(ranged, found, {"Loop A:12|2026-12-05"})
    assert not watches.is_new(ranged, found, {"Loop A:12|2026-12-06"})  # past the stay
