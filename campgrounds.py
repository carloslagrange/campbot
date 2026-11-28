"""The campground list: config.yaml plus the changes made in the dashboard.

Additions and removals made in the app are kept in data/campgrounds.json (ignored by git), so config.yaml stays
as written and updating the code never conflicts with them. The dashboard and the scheduled check both read the
merged list.
"""
import json
import math
import os
import re
import threading
import time

import yaml

import snapshot
from http_util import request_json
from providers import reservecalifornia

USER_FILE = os.path.join(snapshot.DATA_DIR, "campgrounds.json")
CATALOG_TTL = 6 * 3600
DEFAULT_DAYS = 60
MIN_DAYS, MAX_DAYS = 14, 183  # ReserveCalifornia releases about six months ahead
TIDE_STATIONS = "https://api.tidesandcurrents.noaa.gov/mdapi/prod/webapi/stations.json?type=tidepredictions"
BUOY_OBSERVATIONS = "https://www.ndbc.noaa.gov/data/latest_obs/latest_obs.txt"
NEAR_COAST_KM = 5     # a park this close to a tide station is assumed to be on the water
TIDE_KM = 40          # how far to look for a tide station once a park is marked as a beach
BUOY_KM = 50

_lock = threading.Lock()
_cache: dict = {}


def slug(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")


def user_changes() -> dict:
    try:
        with open(USER_FILE) as f:
            saved = json.load(f)
    except FileNotFoundError:
        saved = {}
    # A damaged file raises: better to report it than to silently drop someone's campgrounds.
    return {"added": saved.get("added", []), "removed": saved.get("removed", []),
            "settings": saved.get("settings", {}),  # per park: {"days_ahead": n}
            "order": saved.get("order", [])}  # park names, as arranged in the app


def _save(changes: dict):
    os.makedirs(os.path.dirname(USER_FILE), exist_ok=True)
    with open(USER_FILE + ".tmp", "w") as f:
        json.dump(changes, f, indent=1)
    os.replace(USER_FILE + ".tmp", USER_FILE)


def load(config_path: str) -> dict:
    """config.yaml with the app's changes applied."""
    with open(config_path) as f:
        cfg = yaml.safe_load(f) or {}
    changes = user_changes()
    hidden = set(changes["removed"]) | {c["name"] for c in changes["added"]}
    parks = [c for c in cfg.get("campgrounds") or [] if c["name"] not in hidden] + changes["added"]
    rank = {name: i for i, name in enumerate(changes["order"])}
    parks.sort(key=lambda c: rank.get(c["name"], len(rank)))  # parks added since go last, as listed
    cfg["campgrounds"] = [_with_window(c, changes["settings"].get(c["name"])) for c in parks]
    return cfg


def _with_window(cg: dict, setting) -> dict:
    """Apply a search window chosen in the app. Slack covers at most two months, unless the park's own settings
    already asked for longer (`slack_days_ahead`, or else its `days_ahead` as written)."""
    out = {**cg, "slack_days_ahead": cg.get("slack_days_ahead",
                                            max(DEFAULT_DAYS, int(cg.get("days_ahead", DEFAULT_DAYS))))}
    if setting and setting.get("days_ahead"):
        out["days_ahead"] = setting["days_ahead"]
    return out


def set_window(name: str, days, config_path: str):
    """How far ahead to search one park, counted from today."""
    if type(days) is not int or not MIN_DAYS <= days <= MAX_DAYS:
        raise ValueError("Choose a window between 2 weeks and 6 months.")
    with _lock:
        if not any(c["name"] == name for c in load(config_path)["campgrounds"]):
            raise ValueError("Unknown campground.")
        changes = user_changes()
        changes["settings"][name] = {"days_ahead": days}
        _save(changes)


def set_order(ids, config_path: str):
    """The order parks are shown in, from their ids as the dashboard knows them."""
    with _lock:
        names = {slug(c["name"]): c["name"] for c in load(config_path)["campgrounds"]}
        if (not isinstance(ids, list) or not all(isinstance(i, str) and i in names for i in ids)
                or len(set(ids)) != len(ids)):
            raise ValueError("That list no longer matches your campgrounds. Reload the page.")
        changes = user_changes()
        changes["order"] = [names[i] for i in ids]
        _save(changes)


def add(cg: dict, config_path: str):
    with _lock:
        if any(slug(c["name"]) == slug(cg["name"]) for c in load(config_path)["campgrounds"]):
            raise ValueError(f"{cg['name']} is already on your list.")
        changes = user_changes()
        changes["added"].append(cg)
        changes["removed"] = [n for n in changes["removed"] if n != cg["name"]]
        changes["settings"].pop(cg["name"], None)  # the new choice wins over an old one
        _save(changes)


def remove(name: str, config_path: str):
    with _lock:
        changes = user_changes()
        changes["added"] = [c for c in changes["added"] if c["name"] != name]
        with open(config_path) as f:
            listed = any(c["name"] == name for c in (yaml.safe_load(f) or {}).get("campgrounds") or [])
        if listed and name not in changes["removed"]:
            changes["removed"].append(name)
        _save(changes)


def restorable(config_path: str) -> list:
    """Campgrounds from config.yaml that were removed in the app, with their original settings."""
    with open(config_path) as f:
        listed = (yaml.safe_load(f) or {}).get("campgrounds") or []
    gone = set(user_changes()["removed"]) - {c["name"] for c in user_changes()["added"]}
    return [c for c in listed if c["name"] in gone]


def restore(name: str):
    with _lock:
        changes = user_changes()
        changes["removed"] = [n for n in changes["removed"] if n != name]
        _save(changes)


# ---------- finding parks (ReserveCalifornia) ----------
def _cached(key, make):
    hit = _cache.get(key)
    if hit and time.time() - hit[0] < CATALOG_TTL:
        return hit[1]
    value = make()
    _cache[key] = (time.time(), value)
    return value


def _rows(path: str) -> list:
    data = request_json("GET", f"{reservecalifornia._base()}/{path}")
    return data if isinstance(data, list) else list(data.values())


def _places() -> dict:
    return _cached("places", lambda: {int(p["PlaceId"]): p for p in _rows("fd/places")})


def _facilities() -> list:
    return _cached("facilities", lambda: _rows("fd/facilities"))


def _city(p: dict) -> str:
    city = str(p.get("City") or "").strip()
    return city.title() if city.isupper() else city


def search(query: str, limit: int = 12) -> list:
    words = query.lower().split()
    # Many listed parks have nothing to reserve (day use, museums): leave those out.
    bookable = {int(f.get("PlaceId") or 0) for f in _facilities()}
    found = []
    for pid, p in _places().items():
        if pid not in bookable:
            continue
        text = f"{p.get('Name', '')} {p.get('Description', '')} {p.get('City', '')}".lower()
        if all(w in text for w in words):
            found.append({"place_id": pid, "name": p.get("Name"), "city": _city(p)})
    found.sort(key=lambda r: (not r["name"].lower().startswith(words[0]) if words else False, r["name"]))
    return found[:limit]


def _km(a_lat, a_lon, b_lat, b_lon):
    x = math.radians(b_lon - a_lon) * math.cos(math.radians((a_lat + b_lat) / 2))
    return 6371 * math.hypot(x, math.radians(b_lat - a_lat))


def _nearest(lat, lon, points):
    best = min(points, key=lambda p: _km(lat, lon, p[1], p[2]), default=None)
    return (best[0], _km(lat, lon, best[1], best[2])) if best else (None, None)


def _tide_points():
    return [(s["id"], float(s["lat"]), float(s["lng"])) for s in request_json("GET", TIDE_STATIONS)["stations"]]


def _buoy_points():
    """Stations that reported a wave height in the latest observations."""
    import urllib.request
    req = urllib.request.Request(BUOY_OBSERVATIONS, headers={"User-Agent": "camp-availability-bot/1.0"})
    lines = urllib.request.urlopen(req, timeout=30).read().decode().splitlines()
    head = lines[0].lstrip("#").split()
    rows = (dict(zip(head, line.split())) for line in lines[2:])
    return [(r["STN"], float(r["LAT"]), float(r["LON"])) for r in rows if r.get("WVHT", "MM") != "MM"]


def beach_stations(lat, lon) -> dict:
    """Nearest tide station and wave buoy; either may be None (inland, or the lookup failed)."""
    out = {"tide_station": None, "surf_buoy": None}
    if lat is None or lon is None:
        return out
    for key, loader, reach in (("tide_station", _tide_points, TIDE_KM), ("surf_buoy", _buoy_points, BUOY_KM)):
        try:
            station, distance = _nearest(lat, lon, _cached(key, loader))
            if station and distance <= reach:
                out[key] = station
        except Exception:
            pass
    if not out["tide_station"]:
        out["surf_buoy"] = None  # a buoy offshore says little about a park that isn't on the water
    return out


def looks_like_beach(name: str, lat, lon) -> bool:
    """The pre-ticked answer for "Beach campground"; the person adding it has the last word."""
    if re.search(r"\bSB\b|\bbeach\b", name, re.I):
        return True
    try:
        _, distance = _nearest(float(lat), float(lon), _cached("tide_station", _tide_points))
        return distance is not None and distance <= NEAR_COAST_KM
    except Exception:
        return False


def place(place_id: int) -> dict:
    p = _places().get(int(place_id))
    if not p:
        raise ValueError("Unknown park.")
    sections = [{"facility_id": int(f["FacilityId"]), "name": str(f["Name"]).strip()}
                for f in sorted(_facilities(), key=lambda f: f.get("OrderBy") or 0) if int(f.get("PlaceId") or 0) == int(place_id)]
    lat, lon = p.get("Latitude") or None, p.get("Longitude") or None
    if lon:
        lon = -abs(float(lon))
    return {"place_id": int(place_id), "name": str(p["Name"]).strip(), "city": _city(p),
            "lat": lat, "lon": lon, "sections": sections}


def build(choice: dict) -> dict:
    """A config entry from what was picked in the app. Everything is checked against ReserveCalifornia's lists."""
    try:
        info = place(int(choice["place_id"]))
        wanted = {int(f) for f in choice["facility_ids"]}
        days = int(choice.get("days_ahead", DEFAULT_DAYS))
        facing = int(choice.get("beach_facing", 240))
    except (KeyError, TypeError, ValueError) as e:
        raise ValueError(str(e) if str(e) == "Unknown park." else "Choose a park and at least one section.")
    sections = {s["facility_id"]: s["name"] for s in info["sections"] if s["facility_id"] in wanted}
    if not sections:
        raise ValueError("Choose at least one section.")
    broken = [name for fid, name in sections.items() if not reservecalifornia.section_works(fid)]
    if broken:
        raise ValueError(f"ReserveCalifornia can't show availability for: {', '.join(broken)}. Untick and try again.")
    cg = {"name": info["name"], "provider": "reservecalifornia", "place_id": info["place_id"],
          "facility_ids": sections, "days_ahead": max(MIN_DAYS, min(MAX_DAYS, days)),
          "slack_days_ahead": DEFAULT_DAYS, "min_nights": 1, "max_nights": 2,
          "weekends_only": bool(choice.get("weekends_only", True)),
          "skip_failed_sections": True}  # one flaky section shouldn't blank a park picked in the app
    if info["lat"] and info["lon"]:
        cg["lat"], cg["lon"] = float(info["lat"]), float(info["lon"])
    if choice.get("beach"):
        cg.update({k: v for k, v in beach_stations(cg.get("lat"), cg.get("lon")).items() if v})
        cg["beach_facing"] = facing % 360
    return cg
