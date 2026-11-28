"""Dashboard data snapshot: every tracked site's open dates plus map/location metadata."""
import json
import os
from datetime import datetime

import report

ICON = 35  # ReserveCalifornia map icons are 35x35 px; MapInfo x/y is the icon's top-left corner


def _site_geo(cg: dict) -> dict:
    """{facility_id: matrix} mapping official-map pixels to [lat, lon].

    site_geo.json holds fits for parks added from the dashboard; a park's own `site_geo` in config wins.
    Each row is [per x, per y, offset], plus an optional (x/1000)^2 term for rows of sites that bend.
    """
    try:
        with open(SITE_GEO_FILE) as f:
            shipped = {int(k): v["geo"] for k, v in json.load(f).items()}
    except OSError:
        shipped = {}
    return {**shipped, **{int(k): v for k, v in (cg.get("site_geo") or {}).items()}}


def _estimate(G, x, y):
    px, py = x + ICON / 2, y + ICON / 2
    terms = (px, py, 1, (px / 1000) ** 2)
    return tuple(round(sum(c * t for c, t in zip(row, terms)), 7) for row in G)


SITE_GEO_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "site_geo.json")
DATA_DIR = os.environ.get("CAMP_DATA_DIR", os.path.join(os.path.dirname(os.path.abspath(__file__)), "data"))
SNAPSHOT_FILE = os.path.join(DATA_DIR, "snapshot.json")


def load() -> dict:
    try:
        with open(SNAPSHOT_FILE) as f:
            return json.load(f)
    except (OSError, ValueError):
        return {"campgrounds": {}}


def save(snap: dict):
    os.makedirs(DATA_DIR, exist_ok=True)
    tmp = SNAPSHOT_FILE + ".tmp"
    with open(tmp, "w") as f:
        json.dump(snap, f, separators=(",", ":"))
    os.replace(tmp, SNAPSHOT_FILE)


def campground_entry(cg: dict, sites, start, end, provider_module, fetched_at: datetime) -> dict:
    """One campground's snapshot entry. `sites` are already filtered by load_campground()."""
    facilities = []
    info_fn = getattr(provider_module, "facility_info", None)
    fids = cg.get("facility_ids") or {}
    if not isinstance(fids, dict):
        fids = {f: str(f) for f in fids}
    for fid, label in fids.items():
        info = (info_fn(int(fid)) if info_fn else None) or {}
        facilities.append({
            "facility_id": int(fid),
            "section": str(label),
            "section_label": report.section_label(str(label)),
            "map_image": info.get("map_image"),
            "lat": info.get("lat"),
            "lon": info.get("lon"),
        })
    premium_on = bool(cg.get("premium", True))
    geo = _site_geo(cg)
    out_sites = []
    for s in sites:
        lat, lon, est = s.lat, s.lon, False
        G = geo.get(s.facility_id)
        if lat is None and G and s.map_x is not None:
            lat, lon = _estimate(G, s.map_x, s.map_y)
            est = True
        out_sites.append({
            "key": report.site_key(s),
            "section": s.section,
            "section_label": report.section_label(s.section),
            "type": s.site_type,
            "type_label": report.type_label(s.site_type),
            "number": report.site_number(s),
            "premium": premium_on and report.is_premium(s),
            "facility_id": s.facility_id,
            "unit_id": s.unit_id,
            "x": s.map_x, "y": s.map_y, "lat": lat, "lon": lon, "geo_est": est,
            "dates": sorted(d.isoformat() for d in s.available_dates),
        })
    # Section pins: centre of the section's (estimated) site positions beats the API's rough point.
    for f in facilities:
        pts = [(x["lat"], x["lon"]) for x in out_sites if x["facility_id"] == f["facility_id"] and x["geo_est"]]
        if pts:
            f["lat"] = round(sum(p[0] for p in pts) / len(pts), 7)
            f["lon"] = round(sum(p[1] for p in pts) / len(pts), 7)
    return {
        "name": cg["name"],
        "provider": cg["provider"],
        "place_id": cg.get("place_id"),
        "tide_station": cg.get("tide_station"),
        "start": start.isoformat(),
        "end": end.isoformat(),
        "fetched_at": fetched_at.isoformat(timespec="seconds"),
        "facilities": facilities,
        "sites": out_sites,
    }


def remove(name: str):
    snap = load()
    if snap.get("campgrounds", {}).pop(name, None) is not None:
        save(snap)


def update(entries: dict):
    """Merge {name: entry} into the snapshot; campgrounds not given keep their last entry."""
    snap = load()
    snap.setdefault("campgrounds", {}).update(entries)
    snap["updated_at"] = max((e["fetched_at"] for e in snap["campgrounds"].values()), default=None)
    save(snap)
