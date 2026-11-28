"""Recreation.gov provider (public JSON availability endpoint)."""
import time
from datetime import date, datetime, timedelta

from http_util import request_json
from models import Site

BASE = "https://www.recreation.gov/api/camps/availability/campground/{id}/month"
SEARCH = "https://www.recreation.gov/api/search"


def _months(start: date, end: date):
    d = start.replace(day=1)
    while d <= end:
        yield d
        d = (d.replace(day=28) + timedelta(days=4)).replace(day=1)


def fetch(cg: dict, start: date, end: date) -> list[Site]:
    """Return Sites with available_dates for [start, end]."""
    sites: dict[str, Site] = {}
    for month in _months(start, end):
        data = request_json(
            "GET",
            BASE.format(id=cg["campground_id"]),
            params={"start_date": f"{month.isoformat()}T00:00:00.000Z"},
        )
        for sid, c in data.get("campsites", {}).items():
            site = sites.setdefault(
                sid,
                Site(
                    section=c.get("loop") or "All",
                    site_type=c.get("campsite_type") or "Campsite",
                    site_id=c.get("site") or sid,
                ),
            )
            for ts, status in c.get("availabilities", {}).items():
                if status == "Available":
                    d = datetime.fromisoformat(ts.replace("Z", "+00:00")).date()
                    if start <= d <= end:
                        site.available_dates.add(d)
        time.sleep(0.5)
    return list(sites.values())


def lookup(name: str):
    data = request_json(
        "GET", SEARCH, params={"q": name, "entity_type": "campground", "size": 10}
    )
    for r in data.get("results", []):
        print(f"recgov  campground_id={r.get('entity_id')}  {r.get('name')}  ({r.get('parent_name', '')})")
