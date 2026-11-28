"""ReserveCalifornia provider (UseDirect / Tyler backend).

Unofficial API. The base URL is read from the site's own /config.json (rdrApiUrl) so it
keeps working if the backend host moves; FALLBACK_BASE is used if that fetch fails.
Use `python check.py --debug-rc <facility_id>` to dump a raw response.
"""
import re
import sys
import time
from datetime import date, datetime, timedelta

from http_util import request_json
from models import Site

CONFIG_URL = "https://www.reservecalifornia.com/config.json"
FALLBACK_BASE = "https://california-rdr.prod.cali.rd12.recreation-management.tylerapp.com/rdr"
CHUNK_DAYS = 14
_base_cache = None
_booking_limit: date | None = None  # last date the API says can be booked
FACILITY_INFO: dict[int, dict] = {}   # facility_id -> name, map image, lat/lon (filled by parse_grid)
MAP_IMAGE_BASE = "https://www.reservecalifornia.com/images/"


def _ca_lon(v):
    """Longitudes here are all west; the API sometimes drops the sign (e.g. San Clemente West)."""
    return -abs(float(v)) if v else None


def _coord(v):
    return float(v) if v else None


def facility_info(facility_id: int) -> dict | None:
    return FACILITY_INFO.get(int(facility_id))


def _base() -> str:
    global _base_cache
    if _base_cache is None:
        try:
            _base_cache = request_json("GET", CONFIG_URL)["rdrApiUrl"].rstrip("/")
        except Exception:
            _base_cache = FALLBACK_BASE
    return _base_cache


def booking_limit() -> date | None:
    """The furthest bookable night, once any availability has been read."""
    return _booking_limit


def _grid(facility_id: int, start: date, end: date) -> dict:
    payload = {
        "FacilityId": facility_id,
        "UnitTypeId": 0,
        "StartDate": start.strftime("%m-%d-%Y"),
        "EndDate": end.strftime("%m-%d-%Y"),
        "InSeasonOnly": True,
        "WebOnly": True,
        "IsADA": False,
        "SleepingUnitId": 0,
        "MinVehicleLength": 0,
        "UnitCategoryId": 0,
        "UnitTypesGroupIds": [],
    }
    data = request_json(
        "POST", f"{_base()}/search/grid", json=payload,
        headers={"Content-Type": "application/json"},
    )
    global _booking_limit
    try:
        _booking_limit = date.fromisoformat(str(data.get("MaxDate"))[:10])
    except ValueError:
        pass
    return data


def section_works(facility_id: int) -> bool:
    """Whether availability can be read for a section; a few return a server error, which would fail the whole park."""
    start = date.today() + timedelta(days=1)
    try:
        _grid(int(facility_id), start, start + timedelta(days=2))
        return True
    except RuntimeError:
        return False


def parse_grid(data: dict, section: str, sites: dict, start: date, end: date, facility_id=None):
    fac = data.get("Facility") or {}
    fid = int(facility_id or fac.get("FacilityId") or 0) or None
    if fid and fid not in FACILITY_INFO:
        img = fac.get("FacilityImage")
        FACILITY_INFO[fid] = {
            "facility_id": fid,
            "name": fac.get("Name") or section,
            "map_image": img or None,                       # path under MAP_IMAGE_BASE
            "lat": _coord(fac.get("Latitude")),
            "lon": _ca_lon(fac.get("Longitude")),
        }
    for uid, u in (fac.get("Units") or {}).items():
        name = str(u.get("Name") or uid)
        # "Premium Campsite #1" -> type "Premium Campsite"
        site_type = re.sub(r"\s*#\S+$", "", name) or "Campsite"
        mi = u.get("MapInfo") or {}
        site = sites.setdefault(
            f"{section}:{uid}",
            Site(section=section, site_type=site_type, site_id=name, facility_id=fid,
                 unit_id=int(u.get("UnitId") or uid),
                 map_x=_coord(mi.get("ImageCoordinateX")) if "ImageCoordinateX" in mi else None,
                 map_y=_coord(mi.get("ImageCoordinateY")) if "ImageCoordinateY" in mi else None,
                 lat=_coord(mi.get("Latitude")), lon=_ca_lon(mi.get("Longitude"))),
        )
        for s in (u.get("Slices") or {}).values():
            d = datetime.fromisoformat(s["Date"][:10]).date()
            if start <= d <= end:
                # Dates that haven't been released yet have no entry at all, booked or free.
                site.listed_through = max(d, site.listed_through or d)
                if s.get("IsFree"):
                    site.available_dates.add(d)


UNIT_IMAGE_BASE = "https://www.reservecalifornia.com/images/California/"


def unit_details(unit_id: int, day: date, nights: int) -> dict:
    """Site details for the booking panel: rate, fee, limits, amenities (cleaned)."""
    d = request_json("GET", f"{_base()}/search/details/{int(unit_id)}/startdate/{day.isoformat()}/nights/{int(nights)}/0/0")
    unit, nu, ut = d.get("Unit") or {}, d.get("NightlyUnit") or {}, d.get("UnitType") or {}
    hhmm = lambda v: v[11:16] if isinstance(v, str) and len(v) >= 16 else None
    amen = sorted((d.get("Amenities") or {}).values(), key=lambda a: a.get("OrderBy") or 0)
    num = lambda v: float(v) if v not in (None, "") else None
    return {
        "unit_id": unit.get("UnitId"),
        "name": unit.get("Name"),
        "facility": d.get("FacilityName"),
        "unit_type": ut.get("Name"),
        "rate": num(d.get("Rate")),
        "fee": num(d.get("Fee")),
        "max_stay": d.get("MaxStay"),
        "use_type": d.get("UseTypeName"),
        "pull_in": d.get("PullInTypeName"),
        "max_occupancy": nu.get("MaxOccupancy"),
        "max_vehicles": nu.get("MaxVehicles"),
        "check_in": hhmm(nu.get("CheckInStarts")),
        "check_out": hhmm(nu.get("CheckOutTime")),
        "tent": unit.get("IsTentSite"), "rv": unit.get("IsRVSite"), "ada": unit.get("IsADA"),
        "vehicle_length": unit.get("VehicleLength") or None,
        "description_html": unit.get("DescriptionHtml") or "",
        "amenities": [{"name": (a.get("ShortName") or a.get("Name") or "").strip(), "value": str(a.get("Value") or "").strip()}
                      for a in amen if a.get("Name")],
        "images": [i for i in (d.get("Images") or []) if isinstance(i, str)],
    }


def fetch(cg: dict, start: date, end: date) -> list[Site]:
    """cg['facility_ids'] maps facility_id -> section label (or plain list of ids)."""
    facilities = cg["facility_ids"]
    if not isinstance(facilities, dict):
        facilities = {fid: str(fid) for fid in facilities}
    sites: dict[str, Site] = {}
    failed = []
    for fid, label in facilities.items():
        found: dict[str, Site] = {}
        d = start
        try:
            while d <= end and not (_booking_limit and d > _booking_limit):
                chunk_end = min(d + timedelta(days=CHUNK_DAYS - 1), end)
                parse_grid(_grid(int(fid), d, chunk_end), str(label), found, start, end, int(fid))
                d = chunk_end + timedelta(days=1)
                time.sleep(0.5)
        except RuntimeError as e:
            if not cg.get("skip_failed_sections"):
                raise
            failed.append(e)
            print(f"WARNING {cg.get('name')}: skipped section {label}: {e}", file=sys.stderr)
            continue
        sites.update(found)
    if failed and len(failed) == len(facilities):
        raise failed[0]
    return list(sites.values())


def lookup(name: str):
    places = request_json("GET", f"{_base()}/fd/places")
    facilities = request_json("GET", f"{_base()}/fd/facilities")
    pids = []
    for p in places if isinstance(places, list) else []:
        if name.lower() in str(p.get("Name", "")).lower():
            pids.append(p.get("PlaceId"))
            print(f"reservecalifornia  place_id={p.get('PlaceId')}  {p.get('Name')}")
    fac_iter = facilities.values() if isinstance(facilities, dict) else facilities
    for f in fac_iter:
        if f.get("PlaceId") in pids or name.lower() in str(f.get("Name", "")).lower():
            print(f"  facility_id={f.get('FacilityId')}  {f.get('Name')}")


def debug(facility_id: int):
    import json
    s = date.today() + timedelta(days=7)
    print(json.dumps(_grid(facility_id, s, s + timedelta(days=3)), indent=2)[:4000])
