from datetime import date

import highlights


def test_holiday_weekends():
    got = {name: (first, n) for name, first, n in highlights.holidays(date(2027, 1, 1), date(2027, 12, 31))}
    assert got["Martin Luther King Jr. weekend"] == (date(2027, 1, 15), 3)   # Fri before Mon Jan 18
    assert got["Memorial Day weekend"] == (date(2027, 5, 28), 3)             # Memorial Day is May 31
    assert got["Labor Day weekend"] == (date(2027, 9, 3), 3)
    assert got["Fourth of July weekend"] == (date(2027, 7, 2), 3)            # July 4, 2027 is a Sunday
    assert got["Thanksgiving weekend"] == (date(2027, 11, 25), 4)


def test_midweek_fourth_and_range():
    got = {name: (first, n) for name, first, n in highlights.holidays(date(2029, 1, 1), date(2029, 12, 31))}
    assert got["Fourth of July"] == (date(2029, 7, 3), 2)                    # a Wednesday: the night before
    only = highlights.holidays(date(2026, 11, 1), date(2026, 11, 30))
    assert [h[0] for h in only] == ["Thanksgiving weekend"]
