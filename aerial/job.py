"""Build one park's aerial view:  python -m aerial.job "Park Name"

Places any campsites that have no position yet, downloads map, elevation and photo data, and builds the scene
into data/scene/. Progress is written to data/aerial/<park>.json for the dashboard. Needs Pillow.
"""
import json
import os
import sys
import tempfile
import time

import campgrounds
import snapshot
from aerial import locate

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tools", "scene"))
SCENES = os.path.join(snapshot.DATA_DIR, "scene")
STATUS = os.path.join(snapshot.DATA_DIR, "aerial")


def status_file(name):
    return os.path.join(STATUS, campgrounds.slug(name) + ".json")


def report(name, state, message):
    os.makedirs(STATUS, exist_ok=True)
    with open(status_file(name) + ".tmp", "w") as f:
        json.dump({"state": state, "message": message, "at": time.time()}, f)
    os.replace(status_file(name) + ".tmp", status_file(name))


def needs_positions(sites, known):
    """Whether a section's sites still have no usable location."""
    if known:
        return False
    return sum(1 for s in sites if s["lat"] is not None and not s["geo_est"]) < 0.8 * len(sites)


def place(name, cg, entry, folder):
    """Fit every section that needs it and save the fits."""
    import build_scene
    known = snapshot.site_fits(cg)
    taken, found = set(), {}
    for fac in entry["facilities"]:
        fid = fac["facility_id"]
        sites = [s for s in entry["sites"] if s["facility_id"] == fid]
        if not sites or not needs_positions(sites, known.get(fid)):
            continue
        report(name, "locating", f"Locating campsites: {fac['section_label']}")
        point = (fac.get("api_lat") or fac.get("lat") or cg.get("lat"),
                 fac.get("api_lon") or fac.get("lon") or cg.get("lon"))
        if not all(point):
            continue
        drawn = [s for s in sites if s["x"] is not None]
        loose = [s for s in sites if s["x"] is None and s["lat"] is None]
        fit = {"method": "estimated", "fit": "listed location only"}
        if drawn:
            lat, lon = point
            path = f"{folder}/area_{fid}.xml"
            build_scene.fetch_map((lat - 0.008, lon - 0.0095, lat + 0.008, lon + 0.0095), path)
            area = locate.read_map(path)
            fit = locate.match_pitches(drawn, area["pitches"], point) or locate.lay_along_roads(drawn, area, point, taken)
            time.sleep(1)  # be gentle with the map service
        if loose:
            fit["points"] = locate.cluster(loose, point)
        found[fid] = fit
    snapshot.save_fits(found)


def run(name):
    import build_scene
    cfg = campgrounds.load(os.environ.get("CAMP_CONFIG", os.path.join(ROOT, "config.yaml")))
    cg = next((c for c in cfg["campgrounds"] if c["name"] == name), None)
    entry = snapshot.load()["campgrounds"].get(name)
    if not cg or not entry:
        raise SystemExit("Press Refresh for this park first, then try again.")
    with tempfile.TemporaryDirectory(prefix="campbot-scene-") as folder:
        place(name, cg, entry, folder)
        snapshot.apply_fits(cg, entry)
        if not any(s["lat"] is not None for s in entry["sites"]):
            raise SystemExit("No campsite locations could be worked out for this park.")
        with open(f"{folder}/snapshot.json", "w") as f:
            json.dump({"campgrounds": {name: entry}}, f)
        report(name, "downloading", "Downloading map, elevation and photos")
        build_scene.fetch(f"{folder}/snapshot.json", f"{folder}/data")
        report(name, "building", "Building the 3D view")
        build_scene.build(f"{folder}/data", f"{folder}/out")
        os.makedirs(SCENES, exist_ok=True)
        for ext in ("bin", "jpg", "json"):  # the scene counts as present once its .json lands
            leaf = f"{campgrounds.slug(name)}.{ext}"
            with open(f"{folder}/out/{leaf}", "rb") as src, open(os.path.join(SCENES, leaf + ".tmp"), "wb") as dst:
                dst.write(src.read())
            os.replace(os.path.join(SCENES, leaf + ".tmp"), os.path.join(SCENES, leaf))


def main():
    name = sys.argv[1]
    try:
        run(name)
    except SystemExit as e:
        report(name, "error", str(e))
        raise
    except ImportError:
        report(name, "error", "The Pillow library is missing. Run: pip install -r requirements.txt")
        raise
    except Exception as e:
        report(name, "error", f"{type(e).__name__}: {e}"[:300])
        raise
    report(name, "done", "Aerial view ready")


if __name__ == "__main__":
    main()
