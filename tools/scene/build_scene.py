#!/usr/bin/env python3
"""Build the dashboard's aerial-view scene files from OpenStreetMap, USGS elevation and aerial photos.

  build_scene.py fetch SNAPSHOT.json DOWNLOAD_DIR   # download map + elevation data
  build_scene.py build DOWNLOAD_DIR OUT_DIR         # write OUT_DIR/<campground>.json, .bin and .jpg

Needs Pillow (not a runtime dependency of the bot).
Map data (c) OpenStreetMap contributors (ODbL).
Elevation: USGS 3D Elevation Program. Photos: USDA NAIP, served by the USGS National Map.
"""
import array
import json
import math
import os
import random
import re
import sys
import time
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET

STEP = BASE_STEP = 2.5     # terrain grid spacing, metres
MAX_CELLS = 700_000
COAST_STEP = 8.0
TEXTURE_WIDTH = 2048
MAX_PIXELS = 3900  # longest side of one downloaded image
USGS_DEM = "https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer"
USGS_NAIP = "https://imagery.nationalmap.gov/arcgis/rest/services/USGSNAIPPlus/ImageServer"
PAD = 0.0040   # margin around the sites, degrees of latitude (about 440 m)
UA = {"User-Agent": "camp-availability-bot/1.0"}
ROAD_WIDTH = {"motorway": 20, "motorway_link": 8, "primary": 15, "primary_link": 7, "secondary": 12, "tertiary": 10,
              "tertiary_link": 6, "residential": 7, "unclassified": 7, "living_street": 6, "service": 4.5,
              "track": 3, "cycleway": 2.6, "footway": 1.6, "path": 1.6, "steps": 1.8, "pedestrian": 3}


def slug(name):
    return re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")


def fetch_map(bbox, path, depth=0):
    """OpenStreetMap extract for (south, west, north, east); busy areas are fetched in quarters and merged."""
    s, w, n, e = bbox
    url = f"https://api.openstreetmap.org/api/0.6/map?bbox={w:.5f},{s:.5f},{e:.5f},{n:.5f}"
    try:
        data = urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=180).read()
    except urllib.error.HTTPError as err:
        if err.code != 400 or depth >= 3:  # 400: too much data for one request
            raise
        mid_lat, mid_lon = (s + n) / 2, (w + e) / 2
        merged, seen = ET.Element("osm"), set()
        for quarter in ((s, w, mid_lat, mid_lon), (s, mid_lon, mid_lat, e), (mid_lat, w, n, mid_lon), (mid_lat, mid_lon, n, e)):
            fetch_map(quarter, path, depth + 1)
            time.sleep(1)
            for element in ET.parse(path).getroot():
                key = (element.tag, element.get("id"))
                if element.get("id") and key not in seen:
                    seen.add(key)
                    merged.append(element)
        ET.ElementTree(merged).write(path)
        return
    with open(path, "wb") as f:
        f.write(data)


def fetch(snapshot, out):
    os.makedirs(out, exist_ok=True)

    def get(url, path):
        data = urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=180).read()
        if data[:1] == b"{":  # the image services report errors as JSON
            raise SystemExit(f"service error for {path}: {data[:300]}")
        with open(path, "wb") as f:
            f.write(data)

    with open(snapshot) as f:
        parks = json.load(f)["campgrounds"]
    meta = {}
    for name, entry in parks.items():
        pts = [(s["lat"], s["lon"]) for s in entry["sites"] if s["lat"]]
        if not pts:
            continue
        lats, lons = [p[0] for p in pts], [p[1] for p in pts]
        s, n = min(lats) - PAD, max(lats) + PAD
        w, e = min(lons) - PAD * 1.2, max(lons) + PAD * 1.2
        key = slug(name)
        fetch_map((s, w, n, e), f"{out}/{key}.xml")
        wide = (e - w) * 111320 * math.cos(math.radians((s + n) / 2))
        tall = (n - s) * 110950

        def image(base, metres, extra):
            metres = max(metres, wide / MAX_PIXELS, tall / MAX_PIXELS)  # long parks: stay under the service's size limit
            return (f"{base}/exportImage?bbox={w},{s},{e},{n}&bboxSR=4326&imageSR=4326"
                    f"&size={round(wide / metres)},{round(tall / metres)}&adjustAspectRatio=false&f=image&{extra}")

        get(image(USGS_DEM, 1.0, "format=tiff&pixelType=F32&interpolation=RSP_BilinearInterpolation"), f"{out}/{key}_dem.tif")
        get(image(USGS_NAIP, 0.6, "format=png&bandIds=0,1,2"), f"{out}/{key}_rgb.png")
        get(image(USGS_NAIP, 0.6, "format=png&bandIds=3,0,1"), f"{out}/{key}_nir.png")  # near-infrared first
        meta[key] = {"name": name, "bbox": [s, w, n, e], "sites": pts}
        print("fetched", key)
        time.sleep(1)
    with open(f"{out}/meta.json", "w") as f:
        json.dump(meta, f)


def coast_distance(p, segments):
    """Signed metres to the coastline: negative on the water side (right of OSM way direction)."""
    best, side, best_perp = 1e9, 1, 0
    for (ax, ay), (bx, by) in segments:
        dx, dy = bx - ax, by - ay
        L2 = dx * dx + dy * dy or 1e-9
        t = max(0.0, min(1.0, ((p[0] - ax) * dx + (p[1] - ay) * dy) / L2))
        d = math.hypot(p[0] - ax - t * dx, p[1] - ay - t * dy)
        cross = dx * (p[1] - ay) - dy * (p[0] - ax)
        perp = abs(cross) / math.sqrt(L2)
        # At a shared vertex two segments tie; trust the one the point is most squarely beside.
        if d < best - 0.01 or (abs(d - best) <= 0.01 and perp > best_perp):
            best, side, best_perp = d, 1 if cross > 0 else -1, perp
    return best * side


def signed_distance(water, nx, ny):
    """Metres to the water's edge (chamfer transform): positive on land, negative on water."""
    def distance(target):
        far, a, b = 1e9, STEP, STEP * 1.4142
        d = [0.0 if w == target else far for w in water]
        for ys, xs, back in ((range(ny), range(nx), -1), (range(ny - 1, -1, -1), range(nx - 1, -1, -1), 1)):
            for j in ys:
                for i in xs:
                    k = j * nx + i
                    best = d[k]
                    if not best:
                        continue
                    if 0 <= i + back < nx:
                        best = min(best, d[k + back] + a)
                    jj = j + back
                    if 0 <= jj < ny:
                        row = jj * nx
                        best = min(best, d[row + i] + a)
                        if i > 0:
                            best = min(best, d[row + i - 1] + b)
                        if i < nx - 1:
                            best = min(best, d[row + i + 1] + b)
                    d[k] = best
        return d
    to_water, to_land = distance(True), distance(False)
    return [-min(250.0, to_land[k]) if w else min(250.0, to_water[k]) for k, w in enumerate(water)]


def specks(water, nx, ny, smallest):
    """Cells of land patches smaller than `smallest` cells."""
    seen, out = bytearray(len(water)), []
    for start, wet in enumerate(water):
        if wet or seen[start]:
            continue
        seen[start] = 1
        patch, todo = [], [start]
        while todo:
            k = todo.pop()
            patch.append(k)
            i = k % nx
            for n in (k - nx, k + nx, k - 1 if i else -1, k + 1 if i < nx - 1 else -1):
                if 0 <= n < len(water) and not seen[n] and not water[n]:
                    seen[n] = 1
                    todo.append(n)
        if len(patch) < smallest:
            out.extend(patch)
    return out


def inland_terrain(dem, infrared, nx, ny):
    """Heights above the park's water level (or its lowest ground), and which cells are open water.

    Elevation surveys flatten lakes to a single height, so water is a large, dead-flat area that reflects
    little near-infrared light.
    """
    dw, dh = dem.size
    ph_w, ph_h = infrared.size
    dpx, ipx = dem.load(), infrared.load()
    raw, veg = [], []
    for j in range(ny):
        fy = 1 - j / (ny - 1)
        for i in range(nx):
            fx = i / (nx - 1)
            raw.append(dpx[min(dw - 1, int(fx * dw)), min(dh - 1, int(fy * dh))])
            ir, red, _ = ipx[min(ph_w - 1, int(fx * ph_w)), min(ph_h - 1, int(fy * ph_h))]
            veg.append((ir - red) / (ir + red + 1))
    valid = [-100 < h < 4500 for h in raw]
    flat = bytearray(nx * ny)  # 1 = level with all its neighbours
    for j in range(1, ny - 1):
        for i in range(1, nx - 1):
            k = j * nx + i
            around = [raw[k + a + b * nx] for a in (-1, 0, 1) for b in (-1, 0, 1)]
            flat[k] = max(around) - min(around) < 0.03
    water, levels, seen = [False] * (nx * ny), [], bytearray(nx * ny)
    for start in range(nx * ny):
        if not flat[start] or seen[start]:
            continue
        seen[start] = 1
        patch, todo = [], [start]
        while todo:
            k = todo.pop()
            patch.append(k)
            for n in (k - nx, k + nx, k - 1, k + 1):
                if 0 <= n < nx * ny and flat[n] and not seen[n]:
                    seen[n] = 1
                    todo.append(n)
        if len(patch) >= 800 and sorted(veg[k] for k in patch)[len(patch) // 2] < 0.05:
            level = sorted(raw[k] for k in patch)[len(patch) // 2]
            levels.append((len(patch), level))
            for k in patch:  # one cell wider, to cover the rim the flatness test trims off
                for n in (k, k - 1, k + 1, k - nx, k + nx):
                    if 0 <= n < nx * ny and raw[n] < level + 0.3:
                        water[n] = True
    base = max(levels)[1] if levels else min(h for h, ok in zip(raw, valid) if ok)
    heights = [0.0 if wet else max(0.9, h - base + 0.9) if ok else 0.9 for h, ok, wet in zip(raw, valid, water)]
    return heights, water


def paint(photo, infrared, shore_at, size):
    """The aerial photo repainted in the model's style: small objects (cars, RVs) smoothed away, then each
    pixel pulled toward a clean colour for what it is (planting, sand and soil, rock and paving)."""
    from PIL import Image, ImageEnhance, ImageFilter
    base = photo.resize(size, Image.LANCZOS).filter(ImageFilter.MedianFilter(5))
    base = ImageEnhance.Brightness(ImageEnhance.Color(base).enhance(1.12)).enhance(1.1)
    nir = infrared.resize(size, Image.LANCZOS).filter(ImageFilter.MedianFilter(5))
    W, H = size
    out = []
    for n, ((r, g, b), (ir, red, _)) in enumerate(zip(base.getdata(), nir.getdata())):
        lum = (r * 3 + g * 6 + b) / 10
        if (ir - red) > 0.09 * (ir + red):
            tone, ref, k = (84, 112, 60), 95, 0.5
        elif r - b > 14:
            tone, ref, k = (214, 190, 146), 165, 0.42
        else:
            tone, ref, k = (158, 155, 146), 140, 0.3
        light = 0.45 + 0.55 * lum / ref
        px = (r + (min(255, tone[0] * light) - r) * k, g + (min(255, tone[1] * light) - g) * k, b + (min(255, tone[2] * light) - b) * k)
        d = shore_at(n % W, n // W)
        if d < 5:  # surf in the photo would fight the animated water: show wet sand under the edge
            t = min(1.0, (5 - d) / 5)
            px = tuple(v + (w - v) * t for v, w in zip(px, (160, 139, 104)))
        out.append((int(px[0]), int(px[1]), int(px[2])))
    img = Image.new("RGB", size)
    img.putdata(out)
    return img


def forest(plants, sites, bounds, sample, shore_at, rand):
    """Inland parks are often wooded: full trees only around the campsites, and a closed canopy of simpler
    crowns, spaced to touch each other, everywhere else the photos show woodland."""
    x0, y0, x1, y1 = bounds
    reach = 110.0
    cells = {(int(x // reach), int(y // reach)) for x, y in sites}

    def near(x, y):
        i, j = int(x // reach), int(y // reach)
        if not any((i + a, j + b) in cells for a in (-1, 0, 1) for b in (-1, 0, 1)):
            return False
        return any((x - u) ** 2 + (y - v) ** 2 < reach * reach for u, v in sites)

    def wooded(step, jitter):
        gy = y0 + step / 2
        while gy < y1:
            gx = x0 + step / 2
            while gx < x1:
                x, y = gx + rand.uniform(-jitter, jitter), gy + rand.uniform(-jitter, jitter)
                gx += step
                if shore_at(x, y) < 4:
                    continue
                colour, veg, lum, spread = sample(x, y)
                if veg > 0.08 and lum < 125 and spread > 6:
                    yield x, y, colour
            gy += step

    trees = [[round(x, 1), round(y, 1), round(rand.uniform(0.75, 1.25), 2)] for x, y, _ in wooded(4.4, 1.6) if near(x, y)]
    # The fourth number is how light the crown looks in the photo (1 = typical), so stands keep their shading.
    canopy = [[round(x, 1), round(y, 1), round(rand.uniform(0.8, 1.3), 2),
               round(min(1.45, max(0.7, (c[0] * 3 + c[1] * 6 + c[2]) / 10 / 75)), 2)]
              for x, y, c in wooded(6.2, 2.2) if not near(x, y)]
    return {"tree": trees, "shrub": plants["shrub"], "canopy": canopy}


def build_one(key, info, folder, out):
    s, w, n, e = info["bbox"]
    lat0, lon0 = (s + n) / 2, (w + e) / 2
    kx, ky = 111320 * math.cos(math.radians(lat0)), 110950

    def en(lat, lon):
        return ((lon - lon0) * kx, (lat - lat0) * ky)

    def rnd(pts):
        return [[round(x, 1), round(y, 1)] for x, y in pts]

    x0, y0 = en(s, w)
    x1, y1 = en(n, e)
    global STEP  # coarser terrain for sprawling parks, so the browser can still draw them
    STEP = max(BASE_STEP, math.sqrt((x1 - x0) * (y1 - y0) / MAX_CELLS))
    root = ET.parse(f"{folder}/{key}.xml").getroot()
    nodes, trees = {}, []
    for nd in root.findall("node"):
        nodes[nd.get("id")] = (float(nd.get("lat")), float(nd.get("lon")))
        if any(t.get("k") == "natural" and t.get("v") == "tree" for t in nd.findall("tag")):
            x, y = en(*nodes[nd.get("id")])
            if x0 <= x <= x1 and y0 <= y <= y1:
                trees.append((x, y))

    roads, rails, buildings, coast = [], [], [], []
    for way in root.findall("way"):
        tags = {t.get("k"): t.get("v") for t in way.findall("tag")}
        pts = [en(*nodes[r.get("ref")]) for r in way.findall("nd") if r.get("ref") in nodes]
        if len(pts) < 2:
            continue
        closed = len(pts) > 3 and pts[0] == pts[-1]
        if tags.get("natural") == "coastline":
            coast.extend(zip(pts, pts[1:]))
        elif "building" in tags and closed:
            ring = pts[:-1]
            cx, cy = sum(p[0] for p in ring) / len(ring), sum(p[1] for p in ring) / len(ring)
            levels = re.match(r"\d+(\.\d+)?", tags.get("building:levels", ""))
            if x0 <= cx <= x1 and y0 <= cy <= y1:
                buildings.append({"p": rnd(ring), "h": round(float(levels.group()) * 3.1, 1) if levels else 3.8})
        elif tags.get("railway") == "rail":
            rails.append(rnd(pts))
        elif tags.get("highway") in ROAD_WIDTH and tags.get("tunnel") != "yes":
            kind = tags["highway"]
            roads.append({"k": kind, "w": ROAD_WIDTH[kind], "p": rnd(pts)})
    from PIL import Image
    inland = not coast  # no ocean: any lake or river is found in the elevation data and photos instead
    near = [sg for sg in coast if x0 - 1500 < sg[0][0] < x1 + 1500 and y0 - 1500 < sg[0][1] < y1 + 1500]
    nx, ny = int((x1 - x0) / STEP) + 1, int((y1 - y0) / STEP) + 1

    # Rough distance to the mapped coastline, used only to decide which low ground can be sea.
    cx, cy = int((x1 - x0) / COAST_STEP) + 2, int((y1 - y0) / COAST_STEP) + 2
    mapped = [] if inland else [coast_distance((x0 + i * COAST_STEP, y0 + j * COAST_STEP), near)
                                for j in range(cy) for i in range(cx)]

    def mapped_at(x, y):
        return mapped[min(cy - 1, round((y - y0) / COAST_STEP)) * cx + min(cx - 1, round((x - x0) / COAST_STEP))]

    dem = Image.open(f"{folder}/{key}_dem.tif")
    dw, dh = dem.size
    dpx = dem.load()
    if inland:
        heights, water = inland_terrain(dem, Image.open(f"{folder}/{key}_nir.png").convert("RGB"), nx, ny)
    else:
        heights, water = [], []
    for j in range(0 if inland else ny):
        y = y0 + j * (y1 - y0) / (ny - 1)
        row = min(dh - 1, int((y1 - y) / (y1 - y0) * dh))
        for i in range(nx):
            x = x0 + i * (x1 - x0) / (nx - 1)
            h = dpx[min(dw - 1, int((x - x0) / (x1 - x0) * dw)), row]
            valid = -5 < h < 4500  # the service leaves unsurveyed sea as garbage
            d = mapped_at(x, y)
            wet = d < -45 or (d < 25 and (not valid or h < 1.0))
            water.append(wet)
            heights.append(h if valid and not wet else 0.0)
    for k in [] if inland else specks(water, nx, ny, 1500):  # noise offshore can read as tiny islands in the surf
        water[k], heights[k] = True, 0.0
    shore = signed_distance(water, nx, ny)

    def cell(x, y):
        return (min(ny - 1, max(0, round((y - y0) / (y1 - y0) * (ny - 1)))) * nx
                + min(nx - 1, max(0, round((x - x0) / (x1 - x0) * (nx - 1)))))

    photo = Image.open(f"{folder}/{key}_rgb.png").convert("RGB")
    infrared = Image.open(f"{folder}/{key}_nir.png").convert("RGB")
    pw, ph = photo.size
    ppx, ipx = photo.load(), infrared.load()

    def pixel(x, y):
        return (min(pw - 1, max(0, int((x - x0) / (x1 - x0) * pw))), min(ph - 1, max(0, int((y1 - y) / (y1 - y0) * ph))))

    def sample(x, y, r=2):
        """Mean colour, mean vegetation index and brightness spread in a small window."""
        u, v = pixel(x, y)
        px, veg, lums = [0, 0, 0], 0.0, []
        for a in range(-r, r + 1):
            for b in range(-r, r + 1):
                uu, vv = min(pw - 1, max(0, u + a)), min(ph - 1, max(0, v + b))
                c = ppx[uu, vv]
                ir, red, _ = ipx[uu, vv]
                px = [p + q for p, q in zip(px, c)]
                veg += (ir - red) / (ir + red + 1)
                lums.append((c[0] * 3 + c[1] * 6 + c[2]) / 10)
        n = len(lums)
        lum = sum(lums) / n
        return [p / n for p in px], veg / n, lum, math.sqrt(sum((v - lum) ** 2 for v in lums) / n)

    rand = random.Random(key)

    # Planting where the infrared photo shows living vegetation: dark rough canopy is a tree, the rest scrub.
    plants = {"tree": [], "shrub": []}
    gy = y0 + 2
    while gy < y1:
        gx = x0 + 2
        while gx < x1:
            x, y = gx + rand.uniform(-1.4, 1.4), gy + rand.uniform(-1.4, 1.4)
            gx += 3.6
            if shore[cell(x, y)] < 4:
                continue
            _, veg, lum, spread = sample(x, y)
            if veg > 0.14 and lum < 105 and spread > 9:
                plants["tree"].append([round(x, 1), round(y, 1), round(rand.uniform(0.65, 1.15), 2)])
            elif veg > 0.05 and lum < 135 and spread > 6:
                plants["shrub"].append([round(x, 1), round(y, 1), round(rand.uniform(0.6, 1.3), 2)])
        gy += 3.6
    spots = [en(*p) for p in info.get("sites", [])]
    leafy = [sample(x + dx, y + dy)[1] > 0.08 for x, y in spots for dx in (-20, 0, 20) for dy in (-20, 0, 20)]
    wooded = inland or (leafy and sum(leafy) / len(leafy) > 0.35)
    if wooded:
        plants = forest(plants, spots, (x0, y0, x1, y1), sample, lambda x, y: shore[cell(x, y)], rand)
    for kind, limit in (("tree", 12000 if wooded else 5000), ("shrub", 8000), ("canopy", 40000)):
        if len(plants.get(kind, [])) > limit:
            plants[kind] = rand.sample(plants[kind], limit)

    # Boulders where the photo shows grey rock along the water.
    rocks = []
    for _ in range(250000):
        x, y = rand.uniform(x0, x1), rand.uniform(y0, y1)
        if not -3 < shore[cell(x, y)] < 14:
            continue
        c, veg, lum, spread = sample(x, y, 1)
        if veg < 0.05 and lum < 125 and max(c) - min(c) < 34 and spread > 8 and shore[cell(x, y)] > -1:
            rocks.append([round(x, 1), round(y, 1), round(0.35 + rand.random() ** 2 * 1.4, 2)])
    rocks = rocks[:3000]

    for building in buildings:  # roof colour as photographed
        ring = building["p"]
        mx, my = sum(p[0] for p in ring) / len(ring), sum(p[1] for p in ring) / len(ring)
        spots = [(mx, my)] + [((mx + p[0]) / 2, (my + p[1]) / 2) for p in ring[:6]]
        colours = [sample(x, y, 1)[0] for x, y in spots]
        mid = [sorted(c[k] for c in colours)[len(colours) // 2] for k in range(3)]
        building["c"] = "".join(f"{min(255, int(v * 1.08)):02x}" for v in mid)

    tw = TEXTURE_WIDTH
    th = round(tw * (y1 - y0) / (x1 - x0))
    texture = paint(photo, infrared, lambda u, v: shore[cell(x0 + u / tw * (x1 - x0), y1 - v / th * (y1 - y0))], (tw, th))

    os.makedirs(out, exist_ok=True)
    texture.save(f"{out}/{key}.jpg", quality=84)
    grid = array.array("h")  # per cell: height in decimetres, distance to the water in decimetres
    for h, d in zip(heights, shore):
        grid.append(max(-32000, min(32000, round(h * 10))))
        grid.append(round(d * 10))
    if sys.byteorder == "big":
        grid.byteswap()
    with open(f"{out}/{key}.bin", "wb") as f:
        f.write(grid.tobytes())
    scene = {"name": info["name"], "origin": [lat0, lon0], "metres_per_degree": [kx, ky],
             "bounds": [round(v, 1) for v in (x0, y0, x1, y1)], "grid": {"nx": nx, "ny": ny},
             "roads": roads, "rails": rails, "buildings": buildings, "trees": rnd(trees), "plants": plants, "rocks": rocks}
    if inland:
        scene["water"] = "lake" if any(water) else "none"
    with open(f"{out}/{key}.json", "w") as f:
        json.dump(scene, f, separators=(",", ":"))
    size = sum(os.path.getsize(f"{out}/{key}.{x}") for x in ("json", "bin", "jpg"))
    print(f"{key}: {nx}x{ny} grid, {sum(water) / len(water):.0%} water, max {max(heights):.1f} m, "
          f"{len(plants['tree'])} trees, {len(plants.get('canopy', []))} canopy, {len(plants['shrub'])} shrubs, {len(rocks)} rocks, {size // 1024} KB", flush=True)


def build(folder, out):
    with open(f"{folder}/meta.json") as f:
        meta = json.load(f)
    for key, info in meta.items():
        if os.environ.get("ONLY") not in (None, key):
            continue
        build_one(key, info, folder, out)


if __name__ == "__main__":
    if len(sys.argv) != 4 or sys.argv[1] not in ("fetch", "build"):
        sys.exit(__doc__)
    {"fetch": fetch, "build": build}[sys.argv[1]](sys.argv[2], sys.argv[3])
