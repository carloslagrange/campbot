"""The dashboard's queue of aerial-view builds (one at a time, each in its own process) and their status."""
import json
import math
import os
import queue
import subprocess
import sys
import threading

import campgrounds
import snapshot
from aerial import job

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TIMEOUT = 900  # seconds
_queue: "queue.Queue[str]" = queue.Queue()
_waiting: set = set()
_lock = threading.Lock()
_worker = None


def scene_path(leaf: str, shipped_dir: str) -> str:
    """A scene file built on this computer replaces the shipped one."""
    local = os.path.join(job.SCENES, leaf)
    return local if os.path.exists(local) else os.path.join(shipped_dir, "scene", leaf)


def status(name: str):
    try:
        with open(job.status_file(name)) as f:
            found = json.load(f)
    except (OSError, ValueError):
        return None
    if found["state"] not in ("done", "error") and name not in _waiting:
        return {"state": "error", "message": "The build was interrupted. Try again."}
    return {"state": found["state"], "message": found["message"]}


def start(cg: dict, config: str, lock) -> None:
    """Queue a build. `lock` guards the snapshot while new positions are written into it."""
    global _worker
    name = cg["name"]
    with _lock:
        if name in _waiting:
            return
        _waiting.add(name)
        job.report(name, "queued", "Waiting to build")
        _queue.put(name)
        if not _worker or not _worker.is_alive():
            _worker = threading.Thread(target=_work, args=(config, lock), daemon=True)
            _worker.start()


def _work(config, lock):
    while True:
        name = _queue.get()
        try:
            done = subprocess.run([sys.executable, "-m", "aerial.job", name], cwd=ROOT, timeout=TIMEOUT,
                                  env={**os.environ, "CAMP_CONFIG": config}, capture_output=True, text=True)
            if done.returncode:
                sys.stderr.write(f"aerial build failed for {name}:\n{done.stderr[-2000:]}\n")
                if (status(name) or {}).get("state") != "error":
                    job.report(name, "error", "The build stopped unexpectedly. See the dashboard log.")
            cg = next((c for c in campgrounds.load(config)["campgrounds"] if c["name"] == name), None)
            if cg:
                with lock:
                    snapshot.relocate(cg)
        except subprocess.TimeoutExpired:
            job.report(name, "error", "The build took too long and was stopped.")
        except Exception as e:  # never let one park stop the queue
            job.report(name, "error", f"{type(e).__name__}: {e}"[:300])
        finally:
            _waiting.discard(name)


def save_alignment(cg: dict, entry: dict, facility_id: int, geo) -> None:
    """Keep hand-set site positions for one section, after checking they are sensible."""
    section = next((f for f in entry["facilities"] if f["facility_id"] == facility_id), None)
    drawn = [s for s in entry["sites"] if s["facility_id"] == facility_id and s["x"] is not None]
    if not section or not drawn:
        raise ValueError("This section has no drawn sites to line up.")
    ok = (isinstance(geo, list) and len(geo) == 2 and all(isinstance(r, list) and len(r) == 3 for r in geo)
          and all(isinstance(v, (int, float)) and math.isfinite(v) for r in geo for v in r))
    if not ok:
        raise ValueError("Those points don't make a usable fit. Choose points farther apart.")
    lat0 = section.get("api_lat") or section.get("lat") or cg.get("lat")
    lon0 = section.get("api_lon") or section.get("lon") or cg.get("lon")
    for s in drawn:
        lat, lon = snapshot._estimate(geo, s["x"], s["y"])
        if lat0 and lon0 and (abs(lat - lat0) > 0.05 or abs(lon - lon0) > 0.06):
            raise ValueError("That would put sites several kilometres away. Check the points and try again.")
    previous = snapshot.site_fits(cg).get(facility_id) or {}
    snapshot.save_fits({facility_id: {"geo": geo, "method": "manual", "fit": "set in the dashboard",
                                      **({"points": previous["points"]} if previous.get("points") else {})}})
