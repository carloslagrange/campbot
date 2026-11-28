"""What the Home page shows: hard-to-get openings, a search across parks, and when dates become bookable.

Everything here reads the saved snapshot (and history.py); nothing asks ReserveCalifornia.
"""
import re
import threading
import time
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

import history

TZ = ZoneInfo("America/Los_Angeles")
FEED_DAYS = 60
FRI, SAT = 4, 5
TYPES = ("standard", "tent", "hookup", "cabin")


def today() -> date:
    return datetime.now(TZ).date()


def kind_of(site: dict) -> str:
    """One of TYPES, from ReserveCalifornia's site type."""
    t = site.get("type") or site.get("type_label") or ""
    if re.search(r"cabin|cottage|yurt|lodge", t, re.I):
        return "cabin"
    if re.search(r"hook ?up", t, re.I):
        return "hookup"
    if re.search(r"tent|primitive|hike|bike", t, re.I):
        return "tent"
    return "standard"


def _card(cg: dict, s: dict, first: date, nights: int) -> dict:
    return {"cg": cg["id"], "park": cg["name"], "key": s["key"], "number": s["number"], "type": s["type_label"],
            "section": s["section_label"], "premium": bool(s["premium"]), "unit_id": s.get("unit_id"),
            "kind": kind_of(s), "date": first.isoformat(), "nights": nights}


def _days(a: date, b: date):
    while a < b:
        yield a
        a += timedelta(days=1)


# ---------- hard to get, open now ----------
def coveted(snap: dict, parks: list, limit: int = 10, per_park: int = 3) -> list:
    """The best openings, scored on what makes a site hard to get. One card per site."""
    now = today()
    out = []
    for cg in parks:
        entry = snap.get(cg["name"])
        if not entry or not entry.get("sites"):
            continue
        sites = entry["sites"]
        start = max(now + timedelta(days=1), date.fromisoformat(entry["start"]))
        end = min(now + timedelta(days=FEED_DAYS), date.fromisoformat(entry["end"]))
        sets = [set(s["dates"]) for s in sites]
        full = {d: 1 - sum(1 for x in sets if d.isoformat() in x) / len(sites) for d in _days(start, end)}
        past = history.park(cg["name"])
        fast, new = history.speed(past), history.fresh(past)
        best = {}
        for s, free in zip(sites, sets):
            run = []
            for d in list(_days(start, end)) + [None]:
                if d and d.isoformat() in free and len(run) < 3:
                    run.append(d)
                    continue
                if run:
                    scored = _score(cg, s, run, full, fast, new, now)
                    if scored["score"] > best.get(s["key"], {"score": -1})["score"]:
                        best[s["key"]] = scored
                run = [d] if d and d.isoformat() in free else []
        out += sorted(best.values(), key=lambda c: -c["score"])[:per_park * 3]
    out.sort(key=lambda c: (-c["score"], c["date"]))
    picked, count = [], {}
    for c in out:
        if count.get(c["cg"], 0) < per_park:
            picked.append(c)
            count[c["cg"]] = count.get(c["cg"], 0) + 1
        if len(picked) >= limit:
            break
    return picked


def _score(cg, s, run, full, fast, new, now) -> dict:
    days = {d.weekday() for d in run}
    weekend = 2 if {FRI, SAT} <= days else 1 if days & {FRI, SAT} else 0
    fullness = sum(full[d] for d in run) / len(run)
    is_new = any(f"{s['key']}|{d.isoformat()}" in new for d in run)
    hours = fast.get(s["key"])
    quick = 0 if hours is None else 3 if hours < 12 else 2 if hours < 24 else 1 if hours < 72 else 0
    soon = 1 - (run[0] - now).days / FEED_DAYS
    score = 3 * bool(s["premium"]) + weekend + 3 * fullness + 2 * is_new + quick + soon
    reasons = []
    if s["premium"]:
        reasons.append("Premium")
    if weekend == 2:
        reasons.append("Fri + Sat")
    elif weekend:
        reasons.append("Weekend night")
    if fullness >= 0.8:
        reasons.append(f"Park {round(fullness * 100)}% full")
    if is_new:
        reasons.append("New since last check")
    if hours is not None and hours < 72:
        reasons.append(f"Usually booked within {_hours(hours)}")
    card = _card(cg, s, run[0], len(run))
    card.update(score=round(score, 3), reasons=reasons)
    return card


def _hours(h: float) -> str:
    return f"{max(1, round(h))} h" if h < 36 else f"{round(h / 24)} days"


# ---------- search ----------
def find(snap: dict, parks: list, checkin=None, nights=2, mode="dates", ids=None, where="all", types=(),
         premium=False) -> dict:
    """Open sites across parks for a stay, or for any Fri + Sat in the next 8 weeks (mode "weekends")."""
    chosen = [cg for cg in parks if (not ids or cg["id"] in ids)
              and (where == "all" or (where == "beach") == bool(cg.get("coastal")))]
    wanted = set(types) & set(TYPES)

    def match(s):
        return (not wanted or kind_of(s) in wanted) and (not premium or s["premium"])

    def stay(cg, first: date, n: int) -> dict:
        entry = snap.get(cg["name"])
        res = {"cg": cg["id"], "park": cg["name"], "count": 0, "total": 0, "sites": [], "state": "ok"}
        if not entry:
            res["state"] = "nodata"
            return res
        last = first + timedelta(days=n)
        if first.isoformat() < entry["start"] or last.isoformat() > entry["end"]:
            res["state"] = "outside"
            res["through"] = entry["end"]
            return res
        nights_ = [d.isoformat() for d in _days(first, last)]
        sites = [s for s in entry["sites"] if match(s)]
        free = [s for s in sites if all(d in s["dates"] for d in nights_)]
        free.sort(key=lambda s: (not s["premium"], _num(s["number"])))
        res.update(count=len(free), total=len(sites), sites=[_card(cg, s, first, n) for s in free[:4]])
        return res

    if mode == "weekends":
        d = today() + timedelta(days=1)
        while d.weekday() != FRI:
            d += timedelta(days=1)
        weeks = []
        for _ in range(8):
            found = [r for r in (stay(cg, d, 2) for cg in chosen) if r["count"]]
            found.sort(key=lambda r: -r["count"])
            weeks.append({"date": d.isoformat(), "nights": 2, "parks": found, "count": sum(r["count"] for r in found)})
            d += timedelta(days=7)
        return {"mode": "weekends", "weeks": weeks}
    first = date.fromisoformat(checkin) if checkin else today() + timedelta(days=1)
    results = [stay(cg, first, nights) for cg in chosen]
    results.sort(key=lambda r: (r["state"] != "ok", -r["count"], r["park"]))
    return {"mode": "dates", "date": first.isoformat(), "nights": nights, "parks": results,
            "count": sum(r["count"] for r in results)}


def _num(n: str):
    m = re.search(r"\d+", n)
    return (int(m.group()) if m else 0, n)


# ---------- booking window ----------
def _nth_weekday(year, month, weekday, n):
    d = date(year, month, 1)
    d += timedelta(days=(weekday - d.weekday()) % 7)
    return d + timedelta(weeks=n - 1)


def _last_weekday(year, month, weekday):
    d = date(year, month + 1, 1) - timedelta(days=1) if month < 12 else date(year, 12, 31)
    return d - timedelta(days=(d.weekday() - weekday) % 7)


def holidays(start: date, end: date) -> list:
    """Busy holiday weekends between two dates: (name, first night, nights)."""
    out = []
    for y in range(start.year, end.year + 1):
        mondays = [("Martin Luther King Jr. weekend", _nth_weekday(y, 1, 0, 3)),
                   ("Presidents' Day weekend", _nth_weekday(y, 2, 0, 3)),
                   ("Memorial Day weekend", _last_weekday(y, 5, 0)),
                   ("Labor Day weekend", _nth_weekday(y, 9, 0, 1)),
                   ("Indigenous Peoples' Day weekend", _nth_weekday(y, 10, 0, 2))]
        for name, monday in mondays:
            out.append((name, monday - timedelta(days=3), 3))
        july4, wd = date(y, 7, 4), date(y, 7, 4).weekday()  # the weekend it falls in, else the night before
        if wd in (FRI, SAT, 6):
            out.append(("Fourth of July weekend", july4 - timedelta(days=wd - FRI), 3))
        elif wd == 0:
            out.append(("Fourth of July weekend", july4 - timedelta(days=3), 3))
        else:
            out.append(("Fourth of July", july4 - timedelta(days=1), 2))
        thanks = _nth_weekday(y, 11, 3, 4)
        out.append(("Thanksgiving weekend", thanks, 4))
    return sorted((h for h in out if start <= h[1] <= end), key=lambda h: h[1])


def release_calendar(snap: dict) -> dict:
    """ReserveCalifornia opens one more night each morning at 8 AM, about six months ahead."""
    now = today()
    limits = [date.fromisoformat(e["max_date"]) for e in snap.values() if e.get("max_date")]
    furthest = max(limits) if limits else now + timedelta(days=182)
    lead = (furthest - now).days
    days = [{"release": (now + timedelta(days=i)).isoformat(), "night": (furthest + timedelta(days=i)).isoformat()}
            for i in range(1, 15)]
    big = [{"name": name, "night": first.isoformat(), "nights": n,
            "release": (first - timedelta(days=lead)).isoformat(), "open": first <= furthest}
           for name, first, n in holidays(now, now + timedelta(days=lead + 60))]
    return {"furthest": furthest.isoformat(), "lead_days": lead, "estimated": not limits, "days": days, "holidays": big}


# ---------- live lookup for a park that isn't tracked ----------
_live_lock = threading.Lock()
_live_cache: dict = {}
LIVE_TTL = 600


def live(place_id: int, checkin: str, nights: int, types=(), premium=False) -> dict:
    """Ask ReserveCalifornia about one park for one stay (a park not on the list). Nothing is saved."""
    import campgrounds
    import check
    import report
    first = date.fromisoformat(checkin)
    nights = max(1, min(14, int(nights)))
    if not today() <= first <= today() + timedelta(days=200):
        raise ValueError("Choose dates from today up to about six months ahead.")
    key = (int(place_id), first.isoformat(), nights)
    with _live_lock:  # one lookup at a time; the availability service is unofficial
        hit = _live_cache.get(key)
        if not hit or time.time() - hit[0] > LIVE_TTL:
            info = campgrounds.place(int(place_id))
            if not info["sections"]:
                raise ValueError(f"{info['name']} has nothing to reserve.")
            cg = {"name": info["name"], "provider": "reservecalifornia", "place_id": info["place_id"],
                  "facility_ids": {s["facility_id"]: s["name"] for s in info["sections"]}, "skip_failed_sections": True}
            sites = check.load_campground(cg, first, first + timedelta(days=nights - 1))
            hit = (time.time(), info, sites)
            _live_cache[key] = hit
    _, info, sites = hit
    wanted = set(types) & set(TYPES)
    stay = {first + timedelta(days=i) for i in range(nights)}
    rows = [{"key": report.site_key(x), "number": report.site_number(x), "type": x.site_type,
             "type_label": report.type_label(x.site_type), "section_label": report.section_label(x.section),
             "premium": report.is_premium(x), "unit_id": x.unit_id, "free": stay <= x.available_dates} for x in sites]
    rows = [r for r in rows if (not wanted or kind_of(r) in wanted) and (not premium or r["premium"])]
    free = sorted((r for r in rows if r["free"]), key=lambda r: (not r["premium"], _num(r["number"])))
    sections = {}
    for r in rows:
        sec = sections.setdefault(r["section_label"], {"name": r["section_label"], "open": 0, "total": 0})
        sec["total"] += 1
        sec["open"] += r["free"]
    cg = {"id": None, "name": info["name"]}
    return {"place_id": info["place_id"], "park": info["name"], "city": info.get("city"), "date": first.isoformat(),
            "nights": nights, "count": len(free), "total": len(rows),
            "sites": [_card(cg, r, first, nights) for r in free[:6]],
            "sections": sorted(sections.values(), key=lambda x: -x["open"])}
