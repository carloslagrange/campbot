"""Work out where a park's campsites are, for sections that have no GPS or prepared fit.

ReserveCalifornia gives each site a pixel position on its section's drawn map. A fit turns those pixels into
latitude and longitude: lat = a*x + b*y + c (and the same for lon).

  mapped     matched to numbered campsites in OpenStreetMap (usually within about 10 m)
  estimated  the drawing laid along nearby roads: plausible, but individual sites can be far off
"""
import math
import random
import re
import statistics
import xml.etree.ElementTree as ET

ICON = 35
KY = 110950.0
CAMP_ROADS = {"service", "track", "residential", "unclassified", "living_street"}


def _kx(lat):
    return 111320 * math.cos(math.radians(lat))


def _solve(rows, values):
    m = [[sum(r[i] * r[j] for r in rows) for j in range(3)] + [sum(r[i] * v for r, v in zip(rows, values))]
         for i in range(3)]
    for i in range(3):
        p = max(range(i, 3), key=lambda k: abs(m[k][i]))
        m[i], m[p] = m[p], m[i]
        if abs(m[i][i]) < 1e-9:
            raise ZeroDivisionError
        for k in range(3):
            if k != i:
                f = m[k][i] / m[i][i]
                m[k] = [a - f * c for a, c in zip(m[k], m[i])]
    return [m[i][3] / m[i][i] for i in range(3)]


def read_map(path):
    """From an OpenStreetMap extract: numbered pitches, campground roads and campground outlines."""
    root = ET.parse(path).getroot()
    nodes, pitches, roads, areas = {}, [], [], []
    for n in root.findall("node"):
        p = (float(n.get("lat")), float(n.get("lon")))
        nodes[n.get("id")] = p
        t = {x.get("k"): x.get("v") for x in n.findall("tag")}
        if t.get("tourism") == "camp_pitch":
            pitches.append((p, t.get("ref") or t.get("name") or ""))
    for w in root.findall("way"):
        t = {x.get("k"): x.get("v") for x in w.findall("tag")}
        pts = [nodes[r.get("ref")] for r in w.findall("nd") if r.get("ref") in nodes]
        if len(pts) < 2:
            continue
        if t.get("tourism") == "camp_pitch":
            centre = (sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts))
            pitches.append((centre, t.get("ref") or t.get("name") or ""))
        elif t.get("tourism") in ("camp_site", "caravan_site") and len(pts) > 3:
            areas.append(pts)
        elif t.get("highway") in CAMP_ROADS:
            roads.append(pts)
    return {"pitches": pitches, "roads": roads, "areas": areas}


def _digits(text):
    m = re.search(r"\d+", str(text).split("#")[-1])
    return int(m.group()) if m else None


def match_pitches(sites, pitches, point):
    """Fit sites to same-numbered map pitches, ignoring wrong pairings. None unless the fit is convincing."""
    lat0, lon0 = point
    kx = _kx(lat0)
    by_number = {}
    for (lat, lon), ref in pitches:
        n = _digits(ref) if re.fullmatch(r"\D{0,8}\d{1,4}\D{0,2}", ref.strip()) else None
        if n is not None and math.hypot((lat - lat0) * KY, (lon - lon0) * kx) < 1500:
            by_number.setdefault(n, []).append((lat, lon))
    pairs = [((s["x"] + ICON / 2, s["y"] + ICON / 2), q)
             for s in sites for q in by_number.get(_digits(s["number"]), [])]
    if len({p for p, _ in pairs}) < 5:
        return None

    def fit(chosen):
        rows = [(x, y, 1) for (x, y), _ in chosen]
        return [_solve(rows, [q[0] for _, q in chosen]), _solve(rows, [q[1] for _, q in chosen])]

    def error(g, p, q):
        return math.hypot((g[0][0] * p[0] + g[0][1] * p[1] + g[0][2] - q[0]) * KY,
                          (g[1][0] * p[0] + g[1][1] * p[1] + g[1][2] - q[1]) * kx)

    rand, best = random.Random(0), []
    for _ in range(3000):
        try:
            g = fit(rand.sample(pairs, 3))
        except ZeroDivisionError:
            continue
        inliers = {}
        for p, q in pairs:
            e = error(g, p, q)
            if e < 15 and e < inliers.get(p, (99, None))[0]:
                inliers[p] = (e, q)
        if len(inliers) > len(best):
            best = [(p, v[1]) for p, v in inliers.items()]
    if len(best) < max(5, math.ceil(0.3 * len(sites))):
        return None
    try:
        g = fit(best)
    except ZeroDivisionError:
        return None
    ax, ay = g[1][0] * kx, g[0][0] * KY  # metres east, north per pixel across
    bx, by = g[1][1] * kx, g[0][1] * KY  # and per pixel down
    sx, sy = math.hypot(ax, ay), math.hypot(bx, by)
    median = statistics.median(error(g, p, q) for p, q in best)
    plausible = (0.1 < sx < 1.5 and 0.1 < sy < 1.5 and abs((ax * bx + ay * by) / (sx * sy)) < 0.35
                 and ax * by - ay * bx < 0 and median < 12)  # roughly square pixels, not mirrored
    if not plausible:
        return None
    return {"geo": g, "method": "mapped",
            "fit": f"{len(best)} of {len(sites)} sites match numbered campsites in OpenStreetMap, ~{median:.0f} m"}


def lay_along_roads(sites, area, point, taken):
    """Rotate, scale and shift the drawn layout until its sites sit beside nearby campground roads."""
    lat0, lon0 = point
    kx = _kx(lat0)
    cell, half = 4.0, 600.0
    n = int(2 * half / cell)

    def metres(p):
        return ((p[1] - lon0) * kx, (p[0] - lat0) * KY)

    def index(e, north):
        i, j = int((e + half) / cell), int((north + half) / cell)
        return j * n + i if 0 <= i < n and 0 <= j < n else -1

    from PIL import Image, ImageDraw
    grid = lambda p: ((metres(p)[0] + half) / cell, (metres(p)[1] + half) / cell)
    roads = Image.new("L", (n, n), 0)
    for line in area["roads"]:
        ImageDraw.Draw(roads).line([grid(p) for p in line], fill=255, width=1)
    camp = Image.new("L", (n, n), 0)
    for ring in area["areas"]:
        ImageDraw.Draw(camp).polygon([grid(p) for p in ring], fill=255)
    camp = camp.tobytes()
    has_camp = any(camp)
    far = 1e9
    dist = [0.0 if v else far for v in roads.tobytes()]
    if all(d == far for d in dist):
        dist = None
    else:  # chamfer distance transform
        a, b = cell, cell * 1.4142
        for rows, cols, step in ((range(n), range(n), -1), (range(n - 1, -1, -1), range(n - 1, -1, -1), 1)):
            for j in rows:
                for i in cols:
                    k = j * n + i
                    d = dist[k]
                    if not d:
                        continue
                    if 0 <= i + step < n:
                        d = min(d, dist[k + step] + a)
                    if 0 <= j + step < n:
                        r = k + step * n
                        d = min(d, dist[r] + a)
                        if i > 0:
                            d = min(d, dist[r - 1] + b)
                        if i < n - 1:
                            d = min(d, dist[r + 1] + b)
                    dist[k] = d

    pixels = [(s["x"] + ICON / 2, s["y"] + ICON / 2) for s in sites]
    mx, my = sum(p[0] for p in pixels) / len(pixels), sum(p[1] for p in pixels) / len(pixels)
    offsets = [(x - mx, my - y) for x, y in pixels]  # east/north while the drawing is unrotated
    sample = random.Random(1).sample(offsets, min(36, len(offsets)))

    def cost(angle, scale, te, tn, points):
        c, s = math.cos(angle) * scale, math.sin(angle) * scale
        total = 0.0
        for u, v in points:
            k = index(te + c * u - s * v, tn + s * u + c * v)
            if k < 0:
                total += 60
                continue
            total += min(abs(dist[k] - 10), 40)
            if has_camp and not camp[k]:
                total += 15
            if k in taken:
                total += 10
        # Prefer the section's listed location, a usual drawing scale and a north-up drawing.
        turn = abs(math.atan2(math.sin(angle), math.cos(angle)))
        return total / len(points) + 0.02 * math.hypot(te, tn) + 5 * abs(math.log(scale / 0.45)) + 0.6 * turn

    if dist is None:
        best = (0.0, 0.45, 0.0, 0.0)
    else:
        best = min(((math.radians(a), s, e, nn) for a in range(0, 360, 12) for s in (0.3, 0.38, 0.47, 0.6)
                    for e in range(-168, 169, 28) for nn in range(-168, 169, 28)),
                   key=lambda v: cost(*v, sample))
        for turn, grow, step in ((4, 1.08, 8), (1.5, 1.03, 3)):
            a0, s0, e0, n0 = best
            best = min(((a0 + math.radians(da * turn), s0 * grow ** ds, e0 + de * step, n0 + dn * step)
                        for da in range(-2, 3) for ds in range(-1, 2) for de in range(-2, 3) for dn in range(-2, 3)),
                       key=lambda v: cost(*v, sample))
    angle, scale, te, tn = best
    c, s = math.cos(angle) * scale, math.sin(angle) * scale
    for u, v in offsets:
        e, north = te + c * u - s * v, tn + s * u + c * v
        for de in (-cell, 0, cell):
            for dn in (-cell, 0, cell):
                taken.add(index(e + de, north + dn))
    east0, north0 = te - c * mx - s * my, tn - s * mx + c * my
    g = [[s / KY, -c / KY, lat0 + north0 / KY], [c / kx, s / kx, lon0 + east0 / kx]]
    why = "drawing laid along nearby roads" if dist is not None else "no roads mapped nearby: drawing placed as is"
    return {"geo": g, "method": "estimated", "fit": why}


def cluster(sites, point):
    """Positions for sites that aren't on any drawing: a tidy block at the section's listed location."""
    lat0, lon0 = point
    side = max(1, math.ceil(math.sqrt(len(sites))))
    return {s["key"]: [round(lat0 + (i // side - side / 2) * 12 / KY, 7),
                       round(lon0 + (i % side - side / 2) * 12 / _kx(lat0), 7)] for i, s in enumerate(sites)}
