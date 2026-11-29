#!/usr/bin/env python3
"""CampBot dashboard: a local web app (http://127.0.0.1:8765). Stdlib only.

Serves dashboard/static/, the availability snapshot written by check.py, a live
"refresh" for one campground, and a cache of ReserveCalifornia's official site maps.
"""
import json
import os
import re
import sys
import threading
import time
import urllib.request
from datetime import datetime, timedelta
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, quote, unquote, urlparse
from zoneinfo import ZoneInfo

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
import campgrounds  # noqa: E402
import check  # noqa: E402
import highlights  # noqa: E402
import notify  # noqa: E402
import snapshot  # noqa: E402
import watches  # noqa: E402
from providers import reservecalifornia  # noqa: E402
import aerial_builds  # noqa: E402

STATIC = os.path.join(os.path.dirname(os.path.abspath(__file__)), "static")
CONFIG = os.environ.get("CAMP_CONFIG", os.path.join(ROOT, "config.yaml"))
MAP_CACHE = os.path.join(snapshot.DATA_DIR, "maps")
HOST = os.environ.get("CAMP_DASH_HOST", "127.0.0.1")
PORT = int(os.environ.get("CAMP_DASH_PORT") or os.environ.get("PORT") or "8765")
LOCAL_NAMES = ("127.0.0.1", "localhost", "::1")
# Extra names the dashboard answers to while still listening only on this computer: for a reverse proxy or tunnel
# (e.g. Cloudflare Tunnel) that forwards camp.example.com here. Only use one that requires a sign-in first.
ALLOWED_HOSTS = {h.strip().lower().rstrip(".") for h in os.environ.get("CAMP_ALLOWED_HOSTS", "").split(",") if h.strip()}
REFRESH_COOLDOWN = int(os.environ.get("CAMP_REFRESH_COOLDOWN", "300"))  # seconds per campground

_refresh_lock = threading.Lock()
_last_refresh: dict[str, float] = {}
_buoy_cache: dict[str, tuple[float, dict]] = {}
_unit_cache: dict[tuple, tuple[float, dict]] = {}
UNIT_TTL = 6 * 3600
UNIT_IMG_CACHE = os.path.join(snapshot.DATA_DIR, "units")
BUOY_TTL = 600  # NDBC updates about every 30 min


def _num(v):
    try:
        return None if v in ("MM", "", None) else float(v)
    except ValueError:
        return None


def buoy(station: str) -> dict:
    """Latest wave reading from an NDBC realtime2 file (no CORS there, so the server relays it)."""
    hit = _buoy_cache.get(station)
    if hit and time.time() - hit[0] < BUOY_TTL:
        return hit[1]
    req = urllib.request.Request(f"https://www.ndbc.noaa.gov/data/realtime2/{station}.txt",
                                 headers={"User-Agent": "camp-availability-bot/1.0"})
    lines = urllib.request.urlopen(req, timeout=20).read().decode().splitlines()
    head = lines[0].lstrip("#").split()
    rows = [dict(zip(head, ln.split())) for ln in lines[2:50] if ln.strip()]
    waves = [r for r in rows if _num(r.get("WVHT")) is not None]
    if not waves:
        raise ValueError("no recent wave readings")
    r = waves[0]
    out = {
        "station": station,
        "time": f"{r['YY']}-{r['MM']}-{r['DD']}T{r['hh']}:{r['mm']}:00Z",
        "wave_ft": round(_num(r["WVHT"]) * 3.28084, 1),
        "period_s": _num(r.get("DPD")),
        "avg_period_s": _num(r.get("APD")),
        "direction_deg": _num(r.get("MWD")),
        "water_f": round(_num(r["WTMP"]) * 9 / 5 + 32) if _num(r.get("WTMP")) is not None else None,
        "trend": [{"time": f"{w['YY']}-{w['MM']}-{w['DD']}T{w['hh']}:{w['mm']}:00Z",
                   "wave_ft": round(_num(w["WVHT"]) * 3.28084, 1)} for w in waves[:24]],
    }
    _buoy_cache[station] = (time.time(), out)
    return out


slug = campgrounds.slug


def load_config() -> dict:
    return campgrounds.load(CONFIG)


def find_cg(cfg: dict, cg_slug: str):
    return next((c for c in cfg["campgrounds"] if slug(c["name"]) == cg_slug), None)


def _aerial_info(name: str, entry: dict) -> dict:
    scene = aerial_builds.scene_path(slug(name) + ".json", STATIC)
    built = os.path.exists(scene)
    return {
        "aerial": built,
        "aerial_version": int(os.path.getmtime(scene)) if built else None,
        "aerial_build": aerial_builds.status(name),
        "aerial_rough": [f["facility_id"] for f in entry.get("facilities") or [] if f.get("position") == "estimated"],
    }


def campgrounds_payload() -> list:
    cfg, snap = load_config(), snapshot.load()["campgrounds"]
    out = []
    for c in cfg["campgrounds"]:
        entry = snap.get(c["name"]) or {}
        pts = [(f["lat"], f["lon"]) for f in entry.get("facilities") or [] if f.get("lat") and f.get("lon")]
        out.append({
            "id": slug(c["name"]),
            "name": c["name"],
            "provider": c["provider"],
            "place_id": c.get("place_id"),
            "tide_station": c.get("tide_station"),
            "surf_buoy": c.get("surf_buoy"),
            "beach_facing": c.get("beach_facing"),
            "premium": bool(c.get("premium", True)),
            "lat": sum(p[0] for p in pts) / len(pts) if pts else c.get("lat"),
            "lon": sum(p[1] for p in pts) / len(pts) if pts else c.get("lon"),
            "coastal": bool(c.get("tide_station") or c.get("surf_buoy") or c.get("beach_facing") is not None),
            **_aerial_info(c["name"], entry),
            "days_ahead": int(c.get("days_ahead", campgrounds.DEFAULT_DAYS)),
            "max_date": entry.get("max_date"),
            "fetched_at": entry.get("fetched_at"),
            "has_data": bool(entry),
        })
    return out


def _home_parks() -> list:
    return [{"id": slug(c["name"]), "name": c["name"],
             "coastal": bool(c.get("tide_station") or c.get("surf_buoy") or c.get("beach_facing") is not None)}
            for c in load_config()["campgrounds"]]


def home_payload() -> dict:
    """The Home page's feed of hard-to-get openings and the booking window (from the snapshot only)."""
    snap = snapshot.load()["campgrounds"]
    return {"coveted": highlights.coveted(snap, _home_parks()), "releases": highlights.release_calendar(snap)}


def find_payload(q: dict) -> dict:
    one = lambda k, d="": q.get(k, [d])[0]
    many = lambda k: [x for x in one(k).split(",") if x]
    try:
        nights = max(1, min(14, int(one("nights", "2") or 2)))
        checkin = one("checkin") or None
        if checkin:
            datetime.strptime(checkin, "%Y-%m-%d")
    except ValueError:
        raise ValueError("Choose a check-in date and number of nights.")
    return highlights.find(snapshot.load()["campgrounds"], _home_parks(), checkin, nights,
                           mode="weekends" if one("mode") == "weekends" else "dates", ids=set(many("parks")),
                           where=one("where", "all") if one("where") in ("beach", "inland") else "all",
                           types=many("types"), premium=one("premium") == "1")


def watches_payload() -> dict:
    data, cfg = watches.read(), load_config()
    parks = {c["name"]: c for c in cfg["campgrounds"]}
    items = []
    for w in data["items"]:
        cg = parks.get(w["park"])
        link = cg and check.booking_url(cg)
        found = [{**f, "url": link(datetime.strptime(f["date"], "%Y-%m-%d").date(),
                                   min(f["nights"], watches.MAX_NIGHTS)) if link else None}
                 for f in w.get("found") or []]
        now = watches.today().isoformat()
        passed = bool(w["checkin"]) and (w["until"] <= now if w.get("until") else w["checkin"] < now)
        items.append({**{k: w.get(k) for k in ("id", "park", "checkin", "until", "nights", "sites", "label", "weekends",
                                              "checked_at", "error")},
                      "cg": slug(w["park"]), "found": [] if passed else found,
                      "note": "passed" if passed else "removed" if not cg else w.get("note")})
    return {"items": items, "settings": data["settings"], "ran_at": data["ran_at"],
            "requests_per_day": watches.requests_per_day(data, parks),
            "choices": {"dated": watches.DATED_CHOICES, "any": watches.ANY_CHOICES}}


def refresh(cg: dict) -> dict:
    """Live fetch one campground into the snapshot. Never touches Slack state."""
    tz = ZoneInfo(load_config().get("timezone", "America/Los_Angeles"))
    now = datetime.now(tz)
    start = now.date() + timedelta(days=1)
    end = start + timedelta(days=int(cg.get("days_ahead", 60)))
    sites = check.load_campground(cg, start, end)
    entry = snapshot.campground_entry(cg, sites, start, end, check.PROVIDERS[cg["provider"]], now)
    snapshot.update({cg["name"]: entry})
    return entry


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=STATIC, **kw)

    def log_message(self, fmt, *args):  # log API calls and errors only
        if "/api/" in self.path or (len(args) > 1 and str(args[1])[:1] in "45"):
            sys.stderr.write("%s %s\n" % (self.log_date_time_string(), fmt % args))

    def end_headers(self):
        if self.path.startswith("/api/"):
            self.send_header("Cache-Control", "no-store")
        elif not self.path.startswith("/mapimg/"):
            self.send_header("Cache-Control", "no-cache")  # always pick up edited static files
        super().end_headers()

    def _json(self, obj, status=200):
        body = json.dumps(obj).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        u = urlparse(self.path)
        q = parse_qs(u.query)
        if u.path.startswith("/api/") and not self._local_host():
            return self._json({"error": "Open the dashboard at its local address."}, 403)
        if u.path == "/api/campgrounds":
            return self._json(campgrounds_payload())
        if u.path == "/api/watches":
            return self._json(watches_payload())
        if u.path == "/api/notify":
            return self._json(notify.public())
        if u.path == "/api/home":
            return self._json(home_payload())
        if u.path == "/api/lookup":
            try:
                one = lambda k, d="": q.get(k, [d])[0]
                return self._json(highlights.live(int(one("place")), one("checkin"), int(one("nights", "2") or 2),
                                                  [x for x in one("types").split(",") if x], one("premium") == "1"))
            except ValueError as e:
                return self._json({"error": str(e) or "Choose a park and dates."}, 400)
            except Exception as e:
                return self._json({"error": f"ReserveCalifornia didn't answer: {e}"}, 502)
        if u.path == "/api/find":
            try:
                return self._json(find_payload(q))
            except ValueError as e:
                return self._json({"error": str(e)}, 400)
        if u.path == "/api/removed":
            return self._json([c["name"] for c in campgrounds.restorable(CONFIG)])
        if u.path in ("/api/search", "/api/place"):
            return self._catalog(u.path, q)
        if u.path == "/api/availability":
            cg = find_cg(load_config(), q.get("cg", [""])[0])
            if not cg:
                return self._json({"error": "Unknown campground"}, 404)
            entry = snapshot.load()["campgrounds"].get(cg["name"])
            if not entry:
                return self._json({"error": "No data yet. Press Refresh."}, 404)
            return self._json(entry)
        if u.path.startswith("/mapimg/"):
            return self._map_image(unquote(u.path[len("/mapimg/"):]))
        if u.path == "/api/unit":
            return self._unit(q)
        if u.path.startswith("/unitimg/"):
            return self._unit_image(u.path[len("/unitimg/"):])
        if u.path == "/api/buoy":
            st = q.get("station", [""])[0]
            if not re.fullmatch(r"[A-Za-z0-9]{4,8}", st):
                return self._json({"error": "Bad station"}, 400)
            try:
                return self._json(buoy(st.upper()))
            except Exception as e:
                return self._json({"error": f"Buoy unavailable: {e}"}, 502)
        if u.path.startswith("/api/"):
            return self._json({"error": "Not found"}, 404)
        scene = re.fullmatch(r"/scene/([a-z0-9\-]+\.(json|bin|jpg))", u.path)
        if scene:
            return self._scene(scene.group(1))
        return super().do_GET()

    def _scene(self, leaf: str):
        try:
            with open(aerial_builds.scene_path(leaf, STATIC), "rb") as f:
                data = f.read()
        except OSError:
            return self._json({"error": "No aerial model"}, 404)
        self.send_response(200)
        self.send_header("Content-Type", {"json": "application/json", "jpg": "image/jpeg"}.get(
            leaf.rsplit(".", 1)[1], "application/octet-stream"))
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _aerial(self, path, q):
        """Start a build, or save hand-set site positions and rebuild."""
        cg = find_cg(load_config(), q.get("cg", [""])[0])
        if not cg:
            return self._json({"error": "Unknown campground"}, 404)
        entry = snapshot.load()["campgrounds"].get(cg["name"])
        if not entry:
            return self._json({"error": "Press Refresh for this park first."}, 409)
        if path == "/api/align":
            try:
                body = self._body()
                with _refresh_lock:
                    aerial_builds.save_alignment(cg, entry, int(body["facility_id"]), body["geo"])
                    snapshot.relocate(cg)
            except (KeyError, TypeError, ValueError) as e:
                return self._json({"error": str(e) or "Bad request."}, 400)
        aerial_builds.start(cg, CONFIG, _refresh_lock)
        return self._json({"build": aerial_builds.status(cg["name"])}, 202)

    def _body(self, limit: int = 10_000) -> dict:
        if (self.headers.get("Content-Type") or "").split(";")[0] != "application/json":
            raise ValueError("Expected JSON")
        length = int(self.headers.get("Content-Length") or 0)
        if not 0 < length <= limit:
            raise ValueError("Bad request.")
        body = json.loads(self.rfile.read(length))
        if not isinstance(body, dict):
            raise ValueError("Bad request.")
        return body

    def _local_host(self) -> bool:
        """Refuse requests addressed to some other name (a web page rebinding its domain to this computer)."""
        if HOST not in LOCAL_NAMES:
            return True
        name = urlparse("//" + (self.headers.get("Host") or "")).hostname
        return name in LOCAL_NAMES or (name or "").rstrip(".") in ALLOWED_HOSTS

    def _trusted_change(self) -> bool:
        """Changes must come from the dashboard's own page, not from another website open in the browser."""
        origin = self.headers.get("Origin")
        return self._local_host() and (not origin or urlparse(origin).netloc == self.headers.get("Host"))

    def _catalog(self, path, q):
        try:
            if path == "/api/search":
                text = q.get("q", [""])[0].strip()[:60]
                if len(text) < 3:
                    return self._json([])
                tracked = {c.get("place_id") for c in load_config()["campgrounds"]}
                return self._json([{**r, "tracked": r["place_id"] in tracked} for r in campgrounds.search(text)])
            info = campgrounds.place(int(q.get("id", [""])[0]))
            info["beach"] = campgrounds.looks_like_beach(info["name"], info["lat"], info["lon"])
            return self._json(info)
        except ValueError:
            return self._json({"error": "Unknown park"}, 404)
        except Exception as e:
            return self._json({"error": f"ReserveCalifornia didn't answer: {e}"}, 502)

    def _add(self):
        if (self.headers.get("Content-Type") or "").split(";")[0] != "application/json":
            return self._json({"error": "Expected JSON"}, 415)
        try:
            length = int(self.headers.get("Content-Length") or 0)
            if not 0 < length <= 10_000:
                raise ValueError("Bad request.")
            choice = json.loads(self.rfile.read(length))
            if not isinstance(choice, dict):
                raise ValueError("Bad request.")
            if "window" in choice:
                return self._set_window(choice)
            if "order" in choice:
                campgrounds.set_order(choice["order"], CONFIG)
                return self._json({"ok": True})
            if choice.get("restore"):
                campgrounds.restore(str(choice["restore"]))
                return self._json({"id": slug(str(choice["restore"]))})
            cg = campgrounds.build(choice)
            campgrounds.add(cg, CONFIG)
            return self._json({"id": slug(cg["name"])}, 201)
        except ValueError as e:
            return self._json({"error": str(e)}, 400)
        except Exception as e:
            return self._json({"error": f"Couldn't add the campground: {e}"}, 502)

    def _watches(self, path, q):
        """Add a watch, change the schedule, or check one now. Checks from here never post to Slack."""
        try:
            if path == "/api/watches/check":
                watches.run(CONFIG, only=q.get("id", [""])[0], force=True)
            elif path == "/api/watches/settings":
                watches.save_settings(self._body())
            elif path == "/api/watches":
                body = self._body(80_000)  # may name several hundred sites
                cg = find_cg(load_config(), str(body.get("cg", "")))
                entry = cg and snapshot.load()["campgrounds"].get(cg["name"])
                if not entry:
                    raise ValueError("Choose a park that has been refreshed at least once.")
                item = watches.build(body, cg, entry)
                watches.add(item)
                watches.run(CONFIG, only=item["id"], force=True, baseline=True)  # open already: not announced
            else:
                return self._json({"error": "Not found"}, 404)
        except ValueError as e:
            return self._json({"error": str(e)}, 400)
        return self._json(watches_payload())

    def _notify(self, path):
        """Save where alerts go, or send a test message there."""
        try:
            if path == "/api/notify":
                return self._json(notify.public(notify.save(self._body())))
            s = notify.settings()
            if not notify.ready(s):
                raise ValueError("Choose where alerts go and save first.")
            failed = notify.send_all("*CampBot test* \nAlerts will arrive here when something you're watching opens.", s)
            sent = [c for c in notify.active(s) if c not in failed]
            if not sent:
                return self._json({"error": "Couldn't send: " + "; ".join(failed.values()), "failed": failed}, 502)
            return self._json({"sent": sent, "failed": failed, **notify.public(s)})
        except ValueError as e:
            return self._json({"error": str(e)}, 400)
        except Exception as e:
            return self._json({"error": f"Couldn't send: {e}"}, 502)

    def _set_window(self, choice):
        """Save how far ahead to search a park, then fetch it again."""
        cg = find_cg(load_config(), str(choice["window"]))
        if not cg:
            return self._json({"error": "Unknown campground"}, 404)
        campgrounds.set_window(cg["name"], choice.get("days_ahead"), CONFIG)
        saved = {"id": slug(cg["name"])}
        if not _refresh_lock.acquire(timeout=120):
            return self._json({**saved, "warning": "Another refresh is running. Press Refresh shortly."})
        try:
            refresh(find_cg(load_config(), saved["id"]))
            _last_refresh[cg["name"]] = time.time()
        except Exception as e:
            saved["warning"] = f"Couldn't fetch availability ({e}). Press Refresh later."
        finally:
            _refresh_lock.release()
        return self._json(saved)

    def do_DELETE(self):
        u = urlparse(self.path)
        if not self._trusted_change():
            return self._json({"error": "Not allowed"}, 403)
        if u.path == "/api/watches":
            watches.remove(parse_qs(u.query).get("id", [""])[0])
            return self._json(watches_payload())
        if u.path != "/api/campgrounds":
            return self._json({"error": "Not found"}, 404)
        cg = find_cg(load_config(), parse_qs(u.query).get("cg", [""])[0])
        if not cg:
            return self._json({"error": "Unknown campground"}, 404)
        if not _refresh_lock.acquire(timeout=60):  # don't let a running refresh write it back
            return self._json({"error": "A refresh is running. Try again in a moment."}, 409)
        try:
            campgrounds.remove(cg["name"], CONFIG)
            snapshot.remove(cg["name"])
            _last_refresh.pop(cg["name"], None)
        finally:
            _refresh_lock.release()
        return self._json({"removed": cg["name"]})

    def do_POST(self):
        u = urlparse(self.path)
        if not self._trusted_change():
            return self._json({"error": "Not allowed"}, 403)
        if u.path == "/api/campgrounds":
            return self._add()
        if u.path.startswith("/api/watches"):
            return self._watches(u.path, parse_qs(u.query))
        if u.path in ("/api/notify", "/api/notify/test"):
            return self._notify(u.path)
        if u.path in ("/api/aerial", "/api/align"):
            return self._aerial(u.path, parse_qs(u.query))
        if u.path != "/api/refresh":
            return self._json({"error": "Not found"}, 404)
        cg = find_cg(load_config(), parse_qs(u.query).get("cg", [""])[0])
        if not cg:
            return self._json({"error": "Unknown campground"}, 404)
        wait = REFRESH_COOLDOWN - (time.time() - _last_refresh.get(cg["name"], 0))
        if wait > 0:
            return self._json({"error": f"Refreshed recently. Try again in {int(wait // 60) + 1} min.",
                               "retry_after": int(wait)}, 429)
        if not _refresh_lock.acquire(blocking=False):
            return self._json({"error": "A refresh is already running."}, 409)
        try:
            _last_refresh[cg["name"]] = time.time()
            return self._json(refresh(cg))
        except Exception as e:
            _last_refresh.pop(cg["name"], None)
            return self._json({"error": f"Refresh failed: {e}"}, 502)
        finally:
            _refresh_lock.release()

    def _unit(self, q):
        try:
            unit = int(q.get("unit", [""])[0])
            day = datetime.strptime(q.get("date", [""])[0], "%Y-%m-%d").date()
            nights = max(1, min(30, int(q.get("nights", ["1"])[0])))
        except ValueError:
            return self._json({"error": "Bad unit, date or nights"}, 400)
        key = (unit, day.isoformat(), nights)
        hit = _unit_cache.get(key)
        if hit and time.time() - hit[0] < UNIT_TTL:
            return self._json(hit[1])
        try:
            data = reservecalifornia.unit_details(unit, day, nights)
        except Exception as e:
            return self._json({"error": f"Site details unavailable: {e}"}, 502)
        data["image"] = f"/unitimg/{unit}.jpg" if data["images"] else None
        _unit_cache[key] = (time.time(), data)
        return self._json(data)

    def _unit_image(self, name: str):
        m = re.fullmatch(r"(\d{1,9})\.jpg", name)
        if not m:
            return self._json({"error": "Bad image"}, 400)
        path = os.path.join(UNIT_IMG_CACHE, name)
        if not os.path.exists(path):
            try:
                req = urllib.request.Request(f"{reservecalifornia.UNIT_IMAGE_BASE}ParkImages/Units/{m.group(1)}.jpg",
                                             headers={"User-Agent": "camp-availability-bot/1.0"})
                data = urllib.request.urlopen(req, timeout=30).read()
            except Exception as e:
                return self._json({"error": f"Photo unavailable: {e}"}, 404)
            os.makedirs(UNIT_IMG_CACHE, exist_ok=True)
            with open(path + ".tmp", "wb") as f:
                f.write(data)
            os.replace(path + ".tmp", path)
        with open(path, "rb") as f:
            data = f.read()
        self.send_response(200)
        self.send_header("Content-Type", "image/jpeg")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "max-age=604800")
        self.end_headers()
        self.wfile.write(data)

    def _map_image(self, rel: str):
        # Only ReserveCalifornia facility maps, e.g. California/Facilities/SE_709_Middle_Section.jpg
        # Names often carry punctuation, e.g. C_SantaRosa(sites301-380).jpg or "&"; never a further path.
        if not re.fullmatch(r"California/Facilities/[A-Za-z0-9_.\- ()&,'+]+\.(?i:jpg|jpeg|png)", rel) or ".." in rel:
            return self._json({"error": "Bad image path"}, 400)
        path = os.path.join(MAP_CACHE, rel.replace("/", "__"))
        if not os.path.exists(path):
            try:
                req = urllib.request.Request(reservecalifornia.MAP_IMAGE_BASE + quote(rel),
                                             headers={"User-Agent": "camp-availability-bot/1.0"})
                data = urllib.request.urlopen(req, timeout=30).read()
            except Exception as e:
                return self._json({"error": f"Map image unavailable: {e}"}, 502)
            os.makedirs(MAP_CACHE, exist_ok=True)
            with open(path + ".tmp", "wb") as f:
                f.write(data)
            os.replace(path + ".tmp", path)
        with open(path, "rb") as f:
            data = f.read()
        self.send_response(200)
        self.send_header("Content-Type", "image/png" if rel.endswith(".png") else "image/jpeg")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "max-age=86400")
        self.end_headers()
        self.wfile.write(data)


class Server(ThreadingHTTPServer):
    # A page load asks for many files at once; the default queue of 5 resets the overflow.
    request_queue_size = 64


def main():
    if not os.path.exists(CONFIG):
        sys.exit(f"{CONFIG} not found. Start with: cp config.example.yaml config.yaml")
    # The dashboard has no sign-in: anyone who can reach it can change the parks, the watch list and the schedule.
    # It only listens on this computer unless you deliberately allow otherwise.
    if HOST not in ("127.0.0.1", "localhost", "::1") and os.environ.get("CAMP_ALLOW_REMOTE") != "1":
        sys.exit(f"Refusing to listen on {HOST}: CampBot has no sign-in, so anyone who can reach it could change your "
                 "parks and watch list. Use 127.0.0.1, or set CAMP_ALLOW_REMOTE=1 if you really mean it.")
    srv = Server((HOST, PORT), Handler)
    print(f"CampBot dashboard on http://{HOST}:{PORT}", flush=True)
    if ALLOWED_HOSTS:
        print("Also answering to " + ", ".join(sorted(ALLOWED_HOSTS)) + " (CAMP_ALLOWED_HOSTS): make sure whatever "
              "forwards those here asks for a sign-in.", flush=True)
    srv.serve_forever()


if __name__ == "__main__":
    main()
