from collections import Counter
from datetime import date

import report
from models import Site

FRI = date(2026, 12, 4)  # a Friday


def site(n, nights, kind="Campsite", section="Loop A"):
    return Site(section=section, site_type=kind, site_id=f"{kind} #{n}", available_dates=set(nights))


def nights(first, count):
    return [date.fromordinal(first.toordinal() + i) for i in range(count)]


def test_premium_and_keys():
    s = site(7, [FRI], "Premium Campsite")
    assert report.is_premium(s)
    assert not report.is_premium(site(1, [FRI]))
    assert report.site_key(s) == "Loop A:Premium Campsite #7"
    assert report.site_nights([s]) == {"Loop A:Premium Campsite #7|2026-12-04"}
    assert report.premium_site_nights([s, site(1, [FRI])]) == {"Loop A:Premium Campsite #7|2026-12-04"}


def test_windows_need_every_night_free():
    a = site(1, nights(FRI, 2))      # Fri + Sat
    b = site(2, [FRI])               # Fri only
    wins = report.build_windows([a, b], FRI, nights(FRI, 2)[-1], 1, 2, weekends_only=False)
    by = {(w.start, w.nights): w for w in wins}
    assert by[(FRI, 1)].total == 2
    assert by[(FRI, 2)].total == 1 and by[(FRI, 2)].sites == [a]
    assert by[(FRI, 2)].counts == Counter({("Loop A", "Campsite"): 1})


def test_windows_stop_at_the_end_date():
    a = site(1, nights(FRI, 5))
    wins = report.build_windows([a], FRI, FRI, 1, 3, weekends_only=False)
    assert [(w.start, w.nights) for w in wins] == [(FRI, 1)]


def test_weekends_only_skips_midweek_stays():
    mon = date(2026, 12, 7)
    a = site(1, nights(mon, 3))  # Mon, Tue, Wed
    assert report.build_windows([a], mon, date(2026, 12, 9), 1, 2, weekends_only=True) == []
    assert report.build_windows([a], mon, date(2026, 12, 9), 1, 2, weekends_only=False)


def test_premium_list_and_weekend_flag():
    p = site(9, [FRI], "Premium Campsite")
    w = report.build_windows([p, site(1, [FRI])], FRI, FRI, 1, 1, weekends_only=False)[0]
    assert w.premium == [p] and w.is_weekend
    w = report.build_windows([p], FRI, FRI, 1, 1, weekends_only=False, premium_enabled=False)[0]
    assert w.premium == []
