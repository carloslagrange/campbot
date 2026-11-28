"""The watch list: dates and sites to watch, checked more often than the twice-daily digest.

Kinds of watch (each for any site at a park, or for chosen sites):
  dates          a site free for a whole stay
  date range     a site free for at least so many nights in a row, anywhere in the time you have off
  any date       chosen sites only, whenever a night opens within the park's search window

Everything lives in data/watches.json. A watch alerts when something newly opens; what was already open when it
was added is shown in the dashboard but not announced.
"""
import contextlib
import fcntl
import json
import math
import os
import time
import uuid
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

import campgrounds
import check
import report
import snapshot

FILE = os.path.join(snapshot.DATA_DIR, "watches.json")
DEFAULTS = {"dated_minutes": 15, "any_minutes": 60, "all_day": False, "start": "06:00", "end": "23:00",
            "paused": False}
DATED_CHOICES = (15, 30, 60, 120)  # nothing faster: the availability service is unofficial
ANY_CHOICES = (15, 30, 60, 180, 360)
MAX_ITEMS = 40
MAX_NIGHTS = 14
MAX_SITES = 600
MAX_RANGE = 62  # nights in a date range
CHUNK = 14  # nights per availability request


# ---------- storage ----------
@contextlib.contextmanager
def _locked():
    """The saved watch list, written back on exit; the dashboard and the checker take turns."""
    os.makedirs(snapshot.DATA_DIR, exist_ok=True)
    with open(FILE + ".lock", "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        data = read()
        yield data
        with open(FILE + ".tmp", "w") as f:
            json.dump(data, f, indent=1)
        os.replace(FILE + ".tmp", FILE)


def read() -> dict:
    try:
        with open(FILE) as f:
            data = json.load(f)
    except FileNotFoundError:
        data = {}
    settings = {**DEFAULTS, **data.get("settings", {})}
    for key, choices in (("dated_minutes", DATED_CHOICES), ("any_minutes", ANY_CHOICES)):
        if settings[key] not in choices:  # a hand-edited or retired value
            settings[key] = DEFAULTS[key]
    return {"settings": settings, "items": data.get("items", []), "ran_at": data.get("ran_at")}


def save_settings(new: dict) -> dict:
    clean = {}
    for key, choices in (("dated_minutes", DATED_CHOICES), ("any_minutes", ANY_CHOICES)):
        if key in new:
            if new[key] not in choices:
                raise ValueError("Choose one of the listed frequencies.")
            clean[key] = new[key]
    for key in ("all_day", "paused"):
        if key in new:
            clean[key] = bool(new[key])
    for key in ("start", "end"):
        if key in new:
            try:
                clean[key] = datetime.strptime(str(new[key]), "%H:%M").strftime("%H:%M")
            except ValueError:
                raise ValueError("Enter times as hours and minutes.")
    with _locked() as data:
        merged = {**data["settings"], **clean}
        if not merged["all_day"] and merged["start"] == merged["end"]:
            raise ValueError("The start and end times must differ.")
        data["settings"] = merged
    return merged


# ---------- entries ----------
def today(tz: str = "America/Los_Angeles") -> date:
    return datetime.now(ZoneInfo(tz)).date()


def build(choice: dict, cg: dict, entry: dict) -> dict:
    """An entry from what was asked for, checked against the park's saved site list."""
    item = {"id": uuid.uuid4().hex[:10], "park": cg["name"], "checkin": None, "nights": 1, "sites": [],
            "weekends": bool(choice.get("weekends", True)), "created": time.time(),
            "open": [], "checked_at": None, "note": None}
    if choice.get("until") and not choice.get("checkin"):
        raise ValueError("Choose both ends of the date range.")
    if choice.get("checkin"):
        try:
            day = date.fromisoformat(str(choice["checkin"]))
            nights = int(choice.get("nights", 1))
        except (TypeError, ValueError):
            raise ValueError("Choose a check-in date and number of nights.")
        if not today() <= day <= today() + timedelta(days=366):
            raise ValueError("Choose a date from today up to a year ahead.")
        if not 1 <= nights <= MAX_NIGHTS:
            raise ValueError(f"Stays can be 1 to {MAX_NIGHTS} nights.")
        item.update(checkin=day.isoformat(), nights=nights, weekends=False)
        if choice.get("until"):  # a range: `until` is the last possible check-out day
            try:
                until = date.fromisoformat(str(choice["until"]))
            except ValueError:
                raise ValueError("Choose both ends of the date range.")
            length = (until - day).days
            if not 1 <= length <= MAX_RANGE:
                raise ValueError(f"The range must end after it starts, and cover at most {MAX_RANGE} nights.")
            if nights > length:
                raise ValueError("The range is shorter than the nights you need.")
            item["until"] = until.isoformat()
    wanted = choice.get("sites") or []
    if not isinstance(wanted, list) or len(wanted) > MAX_SITES:
        raise ValueError(f"Choose up to {MAX_SITES} sites.")
    for text in wanted:
        text = str(text).strip()
        if not text:
            continue
        # A saved site key picks exactly one site; a typed number picks every site with that number.
        found = [s for s in entry["sites"] if s["key"] == text] or [
            s for s in entry["sites"] if s["number"].lstrip("#").lower() == text.lstrip("#").lower()]
        if not found:
            raise ValueError(f"{cg['name']} has no site {text}.")
        for s in found:
            if not any(x["key"] == s["key"] for x in item["sites"]):
                item["sites"].append({"key": s["key"], "number": s["number"], "section": s["section_label"],
                                      "facility_id": s["facility_id"]})
    if item["sites"] and choice.get("label"):  # how the dashboard described a "select all" choice
        item["label"] = str(choice["label"])[:100]
    if not item["checkin"] and not item["sites"]:
        raise ValueError("Choose dates, or name at least one site.")
    return item


def _same(a, b):
    keys = lambda w: (w["park"], w["checkin"], w.get("until"), w["nights"] if w["checkin"] else w["weekends"],
                      sorted(s["key"] for s in w["sites"]))
    return keys(a) == keys(b)


def add(item: dict):
    with _locked() as data:
        if len(data["items"]) >= MAX_ITEMS:
            raise ValueError(f"The watch list is full ({MAX_ITEMS}). Remove one first.")
        if any(_same(w, item) for w in data["items"]):
            raise ValueError("That's already on your watch list.")
        data["items"].append(item)


def remove(item_id: str):
    with _locked() as data:
        data["items"] = [w for w in data["items"] if w["id"] != item_id]


# ---------- checking ----------
def _facilities(item: dict, cg: dict) -> list:
    if item["sites"]:
        return sorted({s["facility_id"] for s in item["sites"] if s["facility_id"] is not None})
    ids = cg.get("facility_ids") or []
    return sorted(int(i) for i in ids)


def span(item: dict, cg: dict, now: date):
    """(first night, last night) to read for a watch, or None once its dates have passed."""
    if not item["checkin"]:
        first = now + timedelta(days=1)
        return first, first + timedelta(days=int(cg.get("days_ahead", 60)) - 1)
    first = date.fromisoformat(item["checkin"])
    if item.get("until"):  # a range stays useful until its last night has gone by
        first, end = max(first, now), date.fromisoformat(item["until"])
        return (first, end - timedelta(days=1)) if first < end else None
    if first < now:
        return None
    return first, first + timedelta(days=item["nights"] - 1)


def requests_per_check(entries: list, parks: dict, now: date) -> int:
    """Availability requests to check these watches together (shared sections and dates are read once)."""
    seen, total = set(), 0
    for w in entries:
        cg = parks.get(w["park"])
        when = cg and span(w, cg, now)
        if not when:
            continue
        for fid in _facilities(w, cg) or [None]:
            if (w["park"], fid, when) not in seen:
                seen.add((w["park"], fid, when))
                total += math.ceil(((when[1] - when[0]).days + 1) / CHUNK)
    return total


def requests_per_day(data: dict, parks: dict) -> int:
    s, now = data["settings"], today()
    if s["paused"]:
        return 0
    if s["all_day"]:
        minutes = 24 * 60
    else:
        a, b = (int(t[:2]) * 60 + int(t[3:]) for t in (s["start"], s["end"]))
        minutes = (b - a) % (24 * 60)
    return sum(requests_per_check([w for w in data["items"] if bool(w["checkin"]) == dated], parks, now)
               * math.ceil(minutes / s["dated_minutes" if dated else "any_minutes"]) for dated in (True, False))


def in_hours(settings: dict, at: datetime) -> bool:
    if settings["all_day"]:
        return True
    clock, a, b = at.strftime("%H:%M"), settings["start"], settings["end"]
    return a <= clock < b if a < b else clock >= a or clock < b  # the second form runs past midnight


def due(item: dict, settings: dict, now: float) -> bool:
    every = settings["dated_minutes" if item["checkin"] else "any_minutes"] * 60
    return not item["checked_at"] or now - item["checked_at"] >= every - 60  # the timer isn't exact


def look(item: dict, cg: dict, cache: dict, now: date) -> dict:
    """Read availability for one watch: {"open": [keys], "found": [details], "note": str or None}."""
    when = span(item, cg, now)
    if not when:
        return {"open": [], "found": [], "note": "passed"}
    first, last = when
    facilities = _facilities(item, cg)
    key = (cg["name"], tuple(facilities), first, last)
    if key not in cache:
        part = dict(cg)
        if isinstance(cg.get("facility_ids"), dict) and facilities:
            part["facility_ids"] = {f: label for f, label in cg["facility_ids"].items() if int(f) in facilities}
        cache[key] = check.load_campground(part, first, last)
    sites = cache[key]
    limit = check.reservecalifornia.booking_limit()
    if cg["provider"] == "reservecalifornia" and (
            (limit and first > limit) or (sites and all(s.listed_through is None for s in sites))):
        return {"open": [], "found": [], "note": "unreleased"}
    wanted = {s["key"] for s in item["sites"]}
    sites = [s for s in sites if not wanted or report.site_key(s) in wanted]
    found, opened = [], []
    if item.get("until"):
        for s in sites:
            for start, length in _runs(s.available_dates, first, last):
                if length >= item["nights"]:
                    opened += [f"{report.site_key(s)}|{(start + timedelta(days=i)).isoformat()}" for i in range(length)]
                    found.append(_detail(s, start, length))
    elif item["checkin"]:
        nights = {first + timedelta(days=i) for i in range(item["nights"])}
        for s in sites:
            if nights <= s.available_dates:
                opened.append(report.site_key(s))
                found.append(_detail(s, first, item["nights"]))
    else:
        for s in sites:
            for d in sorted(s.available_dates):
                if item["weekends"] and d.weekday() not in report.WEEKEND_NIGHTS:
                    continue
                opened.append(f"{report.site_key(s)}|{d.isoformat()}")
                found.append(_detail(s, d, 1))
    found.sort(key=lambda f: (f["date"], report._num_key(f["number"])))
    return {"open": opened, "found": found, "note": None}


def _runs(free: set, first: date, last: date):
    """(first night, length) of each unbroken stretch of open nights between the two dates."""
    start, d = None, first
    while d <= last + timedelta(days=1):
        if d <= last and d in free:
            start = start or d
        elif start:
            yield start, (d - start).days
            start = None
        d += timedelta(days=1)


def is_new(item: dict, found: dict, new_keys: set) -> bool:
    """Whether a found stay holds anything that wasn't open before."""
    if item["checkin"] and not item.get("until"):
        return found["key"] in new_keys
    first = date.fromisoformat(found["date"])
    return any(f"{found['key']}|{(first + timedelta(days=i)).isoformat()}" in new_keys for i in range(found["nights"]))


def _detail(site, day: date, nights: int) -> dict:
    return {"key": report.site_key(site), "number": report.site_number(site),
            "type": report.type_label(site.site_type), "section": report.section_label(site.section),
            "date": day.isoformat(), "nights": nights}


def message(item: dict, cg: dict, new: list) -> str:
    """The Slack alert for newly opened sites."""
    link = check.booking_url(cg)
    lines = [f"🔔 *Watch list: {cg['name']}*"]
    stays = {}
    for f in new:
        stays.setdefault((f["date"], f["nights"]), []).append(f)
    for (day, nights), found in sorted(stays.items())[:8]:
        first = date.fromisoformat(day)
        when = f"{first:%a, %b} {first.day} · {nights} night{'s' if nights > 1 else ''}"
        if link:
            when = f"<{link(first, min(nights, MAX_NIGHTS))}|{when}>"
        names = ", ".join(f"{f['number']} {f['type']}" for f in found[:12])
        lines.append(f"{when} | {names}{f' and {len(found) - 12} more' if len(found) > 12 else ''}")
    if len(stays) > 8:
        lines.append(f"…and {len(stays) - 8} more dates. See the dashboard.")
    return "\n".join(lines)


def run(config_path: str, post=None, only=None, force=False, baseline=False) -> list:
    """Check the watches that are due and alert about new openings through `post(text)`.

    `baseline` records what is open as already known (when a watch is added). A check without `post` otherwise
    (from the dashboard) shows what it finds but leaves new openings for the scheduled check to announce.
    Returns the messages sent.
    """
    cfg = campgrounds.load(config_path)
    parks = {c["name"]: c for c in cfg["campgrounds"]}
    data = read()
    settings, stamp = data["settings"], time.time()
    here = datetime.now(ZoneInfo(cfg.get("timezone", "America/Los_Angeles")))
    scheduled = not force and only is None
    if scheduled:
        with _locked() as saved:
            saved["ran_at"] = stamp
        if settings["paused"] or not in_hours(settings, here):
            return []
    cache, sent = {}, []
    for item in data["items"]:
        if only is not None and item["id"] != only:
            continue
        cg = parks.get(item["park"])
        if not cg or item.get("note") == "passed" or (scheduled and not due(item, settings, stamp)):
            continue
        try:
            result = look(item, cg, cache, here.date())
        except Exception as e:  # keep what was known and try again next time
            _update(item["id"], checked_at=stamp, error=str(e)[:200])
            continue
        new_keys = set(result["open"]) - set(item["open"])
        new = [f for f in result["found"] if is_new(item, f, new_keys)]
        if post and new:
            text = message(item, cg, new)
            try:
                post(text)
            except Exception as e:  # leave it unrecorded so the alert is tried again
                _update(item["id"], checked_at=stamp, error=f"Slack alert failed: {type(e).__name__}")
                continue
            sent.append(text)
        # Openings count as announced only once sent; ones that closed again can be announced next time.
        known = result["open"] if post or baseline else sorted(set(item["open"]) & set(result["open"]))
        _update(item["id"], checked_at=stamp, error=None, open=known, found=result["found"][:200],
                note=result["note"])
    return sent


def _update(item_id: str, **changes):
    with _locked() as data:
        for w in data["items"]:  # one removed while it was being checked stays removed
            if w["id"] == item_id:
                w.update(changes)
