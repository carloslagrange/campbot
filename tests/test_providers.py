"""Provider parsing, fed saved-shape responses instead of the live sites."""
from datetime import date

from providers import recgov, reservecalifornia as rc

GRID = {"Facility": {
    "FacilityId": 1234, "Name": "Campground (sites 1-40)", "FacilityImage": "maps/1234.png",
    "Latitude": "33.0", "Longitude": "117.29",  # the API sometimes drops the minus sign
    "Units": {
        "501": {"UnitId": 501, "Name": "Premium Campsite #21",
                "MapInfo": {"ImageCoordinateX": "120", "ImageCoordinateY": "80",
                            "Latitude": "33.01", "Longitude": "-117.3"},
                "Slices": {"a": {"Date": "2026-12-04T00:00:00", "IsFree": True},
                           "b": {"Date": "2026-12-05T00:00:00", "IsFree": False},
                           "c": {"Date": "2026-12-20T00:00:00", "IsFree": True}}},  # outside the range
        "502": {"UnitId": 502, "Name": "Campsite #3", "Slices": {}},
    }}}


def test_parse_grid():
    rc.FACILITY_INFO.pop(1234, None)
    sites = {}
    rc.parse_grid(GRID, "Campground", sites, date(2026, 12, 4), date(2026, 12, 10))
    prem = sites["Campground:501"]
    assert prem.site_type == "Premium Campsite" and prem.site_id == "Premium Campsite #21"
    assert prem.available_dates == {date(2026, 12, 4)}        # booked and out-of-range nights left out
    assert prem.listed_through == date(2026, 12, 5)
    assert (prem.map_x, prem.map_y, prem.unit_id, prem.facility_id) == (120.0, 80.0, 501, 1234)
    assert prem.lon == -117.3
    unreleased = sites["Campground:502"]
    assert unreleased.available_dates == set() and unreleased.listed_through is None
    info = rc.facility_info(1234)
    assert info["lon"] == -117.29 and info["map_image"] == "maps/1234.png"


def test_parse_grid_merges_chunks():
    """A park is fetched in two-week pieces; later pieces add to the same sites."""
    sites = {}
    rc.parse_grid(GRID, "Campground", sites, date(2026, 12, 4), date(2026, 12, 10))
    later = {"Facility": {"FacilityId": 1234, "Units": {"501": {"UnitId": 501, "Name": "Premium Campsite #21",
             "Slices": {"x": {"Date": "2026-12-20T00:00:00", "IsFree": True}}}}}}
    rc.parse_grid(later, "Campground", sites, date(2026, 12, 11), date(2026, 12, 24))
    assert sites["Campground:501"].available_dates == {date(2026, 12, 4), date(2026, 12, 20)}


def test_recgov_fetch(monkeypatch):
    calls = []

    def fake(method, url, params=None, **k):
        calls.append(params["start_date"])
        return {"campsites": {"77": {"loop": "Loop B", "campsite_type": "STANDARD NONELECTRIC", "site": "012",
                                     "availabilities": {"2026-12-31T00:00:00Z": "Available",
                                                        "2027-01-01T00:00:00Z": "Reserved",
                                                        "2027-01-02T00:00:00Z": "Available"}}}}
    monkeypatch.setattr(recgov, "request_json", fake)
    monkeypatch.setattr(recgov.time, "sleep", lambda s: None)
    sites = recgov.fetch({"campground_id": 232447}, date(2026, 12, 30), date(2027, 1, 2))
    assert calls == ["2026-12-01T00:00:00.000Z", "2027-01-01T00:00:00.000Z"]  # one request per month
    (s,) = sites
    assert (s.section, s.site_type, s.site_id) == ("Loop B", "STANDARD NONELECTRIC", "012")
    assert s.available_dates == {date(2026, 12, 31), date(2027, 1, 2)}
