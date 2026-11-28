"""Dashboard data snapshot: every tracked site's open dates plus map/location metadata."""
import json
import os
from datetime import datetime, timedelta

import report

ICON = 35  # ReserveCalifornia map icons are 35x35 px; MapInfo x/y is the icon's top-left corner


DATA_DIR = os.environ.get("CAMP_DATA_DIR", os.path.join(os.path.dirname(os.path.abspath(__file__)), "data"))
SNAPSHOT_FILE = os.path.join(DATA_DIR, "snapshot.json")
SITE_GEO_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "site_geo.json")  # shipped fits
LOCAL_GEO_FILE = os.path.join(DATA_DIR, "site_geo.json")  # made on this computer


def _read_fits(path) -> dict:
    try:
        with open(path) as f:
            return {int(k): v for k, v in json.load(f).items()}
    except (OSError, ValueError):
        return {}


def site_fits(cg: dict) -> dict:
    """{facility_id: fit} placing a section's sites on the earth; later sources win.

    A fit's `geo` maps official-map pixels to [lat, lon], one row each: [per x, per y, offset], plus an optional
    (x/1000)^2 term for rows of sites that bend. `points` places individual sites that aren't on a drawing.
    Sources: site_geo.json (shipped), the park's `site_geo` in config, then data/site_geo.json (automatic or
    set in the dashboard).
    """
    config = {int(k): {"geo": v, "method": "prepared"} for k, v in (cg.get("site_geo") or {}).items()}
    shipped = {k: {**v, "method": "prepared"} for k, v in _read_fits(SITE_GEO_FILE).items()}
    local = _read_fits(LOCAL_GEO_FILE)
    # An automatic fit never replaces a prepared one; positions set by hand replace everything.
    auto = {k: v for k, v in local.items() if v.get("method") != "manual"}
    manual = {k: v for k, v in local.items() if v.get("method") == "manual"}
    return {**auto, **shipped, **config, **manual}


def save_fits(fits: dict):
    if not fits:
        return
    merged = {**_read_fits(LOCAL_GEO_FILE), **{int(k): v for k, v in fits.items()}}
    os.makedirs(DATA_DIR, exist_ok=True)
    with open(LOCAL_GEO_FILE + ".tmp", "w") as f:
        json.dump(merged, f, indent=1)
    os.replace(LOCAL_GEO_FILE + ".tmp", LOCAL_GEO_FILE)


def _estimate(G, x, y):
    px, py = x + ICON / 2, y + ICON / 2
    terms = (px, py, 1, (px / 1000) ** 2)
    return tuple(round(sum(c * t for c, t in zip(row, terms)), 7) for row in G)


def apply_fits(cg: dict, entry: dict) -> dict:
    """Give an entry's sites positions from the fits (sites with their own GPS keep it unless set by hand)."""
    fits = site_fits(cg)
    for s in entry["sites"]:
        fit = fits.get(s["facility_id"])
        if not fit or (s["lat"] is not None and not s["geo_est"] and fit["method"] != "manual"):
            continue
        if fit.get("geo") and s["x"] is not None:
            s["lat"], s["lon"] = _estimate(fit["geo"], s["x"], s["y"])
        elif s["key"] in fit.get("points", {}):
            s["lat"], s["lon"] = fit["points"][s["key"]]
        else:
            continue
        s["geo_est"] = True
    # Section pins: centre of the section's (estimated) site positions beats the API's rough point.
    for f in entry["facilities"]:
        f.setdefault("api_lat", f.get("lat"))
        f.setdefault("api_lon", f.get("lon"))
        f["position"] = (fits.get(f["facility_id"]) or {}).get("method")
        pts = [(x["lat"], x["lon"]) for x in entry["sites"] if x["facility_id"] == f["facility_id"] and x["geo_est"]]
        if pts:
            f["lat"] = round(sum(p[0] for p in pts) / len(pts), 7)
            f["lon"] = round(sum(p[1] for p in pts) / len(pts), 7)
    return entry


def relocate(cg: dict):
    """Re-apply fits to a park's saved snapshot."""
    snap = load()
    entry = snap.get("campgrounds", {}).get(cg["name"])
    if entry:
        apply_fits(cg, entry)
        save(snap)


def load() -> dict:
    try:
        with open(SNAPSHOT_FILE) as f:
            snap = json.load(f)
    except (OSError, ValueError):
        return {"campgrounds": {}}
    for entry in (snap.get("campgrounds") or {}).values():
        distinct_labels(entry)
    return snap


def distinct_labels(entry: dict) -> dict:
    """Keep the "(sites ...)" part of a section's name where the short names would be the same, as at South
    Carlsbad with two "Northern End" sections."""
    facilities = entry.get("facilities") or []
    short = {}
    for f in facilities:
        short.setdefault(report.section_label(f["section"]), set()).add(f["section"])
    def label(section):
        brief = report.section_label(section)
        return section if len(short.get(brief, ())) > 1 else brief
    for item in facilities + (entry.get("sites") or []):
        item["section_label"] = label(item["section"])
    return entry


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
    limit_fn = getattr(provider_module, "booking_limit", None)
    limit = limit_fn() if limit_fn else None
    if limit:  # nothing past the last bookable night; `end` is the check-out day after it
        end = min(end, limit + timedelta(days=1))
    premium_on = bool(cg.get("premium", True))
    out_sites = []
    for s in sites:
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
            "x": s.map_x, "y": s.map_y, "lat": s.lat, "lon": s.lon, "geo_est": False,
            "dates": sorted(d.isoformat() for d in s.available_dates),
        })
    listed = max((s.listed_through for s in sites if s.listed_through), default=None)
    return apply_fits(cg, {
        "name": cg["name"],
        "provider": cg["provider"],
        "place_id": cg.get("place_id"),
        "tide_station": cg.get("tide_station"),
        "start": start.isoformat(),
        "end": end.isoformat(),
        "max_date": limit.isoformat() if limit else None,
        "listed_through": listed.isoformat() if listed else None,
        "fetched_at": fetched_at.isoformat(timespec="seconds"),
        "facilities": facilities,
        "sites": out_sites,
    })


def remove(name: str):
    snap = load()
    if snap.get("campgrounds", {}).pop(name, None) is not None:
        save(snap)


def update(entries: dict):
    """Merge {name: entry} into the snapshot; campgrounds not given keep their last entry."""
    snap = load()
    for name, entry in entries.items():
        try:  # learning when sites open and get booked; never at the cost of saving the snapshot
            import history
            history.record(name, snap.get("campgrounds", {}).get(name), entry)
        except Exception as e:
            print(f"WARNING history not recorded for {name}: {e}")
    snap.setdefault("campgrounds", {}).update(entries)
    snap["updated_at"] = max((e["fetched_at"] for e in snap["campgrounds"].values()), default=None)
    save(snap)
