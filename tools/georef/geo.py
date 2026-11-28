"""Georeferencing helper for ReserveCalifornia section maps.

  geo.py drawing FID                      -> drawing_FID.png  (official map + 50px grid + site numbers)
  geo.py sat FID [RADIUS_M] [ZOOM]        -> sat_FID.png      (Esri imagery + 25 m grid, labels = meters E/N of facility point)
  geo.py check FID "px,py=E,N; ..."       -> check_FID.png    (fit transform, draw every site on the imagery, print residuals)
"""
import io, json, math, os, sys, urllib.request
import numpy as np
from PIL import Image, ImageDraw, ImageFont

S = os.environ.get("GEOREF_OUT", os.getcwd())                      # where images/json are written
SNAP_FILE = os.environ.get("CAMP_SNAPSHOT", os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "data", "snapshot.json"))
SNAP = json.load(open(SNAP_FILE))["campgrounds"]
DASH = os.environ.get("CAMP_DASH", "http://127.0.0.1:8765")
ICON = 35
UA = {"User-Agent": "camp-availability-bot/1.0"}
try:
    FONT = ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial.ttf", 13)
    FONT_S = ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial.ttf", 11)
except OSError:
    FONT = FONT_S = ImageFont.load_default()


def facility(fid):
    for cg in SNAP.values():
        for f in cg["facilities"]:
            if f["facility_id"] == fid:
                sites = [s for s in cg["sites"] if s["facility_id"] == fid and s["x"] is not None]
                return cg, f, sites
    raise SystemExit(f"facility {fid} not in snapshot")


def fetch(url):
    return urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=30).read()


def drawing_img(f):
    return Image.open(io.BytesIO(fetch(DASH + "/mapimg/" + f["map_image"]))).convert("RGB")


# ---- web mercator ----
def ll2px(lat, lon, z):
    n = 256 * 2 ** z
    x = (lon + 180) / 360 * n
    y = (1 - math.log(math.tan(math.radians(lat)) + 1 / math.cos(math.radians(lat))) / math.pi) / 2 * n
    return x, y


def px2ll(x, y, z):
    n = 256 * 2 ** z
    lon = x / n * 360 - 180
    lat = math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * y / n))))
    return lat, lon


def en2ll(lat0, lon0, e, n):  # meters east/north of an origin -> lat/lon
    return lat0 + n / 111320, lon0 + e / (111320 * math.cos(math.radians(lat0)))


def ll2en(lat0, lon0, lat, lon):
    return (lon - lon0) * 111320 * math.cos(math.radians(lat0)), (lat - lat0) * 111320


def satellite(lat0, lon0, radius, z):
    cx, cy = ll2px(lat0, lon0, z)
    mpp = 156543.03392 * math.cos(math.radians(lat0)) / 2 ** z  # meters per pixel
    half = radius / mpp
    x0, y0, x1, y1 = cx - half, cy - half, cx + half, cy + half
    tx0, ty0, tx1, ty1 = int(x0 // 256), int(y0 // 256), int(x1 // 256), int(y1 // 256)
    mosaic = Image.new("RGB", ((tx1 - tx0 + 1) * 256, (ty1 - ty0 + 1) * 256))
    for tx in range(tx0, tx1 + 1):
        for ty in range(ty0, ty1 + 1):
            cache = os.path.join(S, "tiles", f"{z}_{tx}_{ty}.jpg")
            if not os.path.exists(cache):
                os.makedirs(os.path.dirname(cache), exist_ok=True)
                open(cache, "wb").write(fetch(f"https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{ty}/{tx}"))
            mosaic.paste(Image.open(cache), ((tx - tx0) * 256, (ty - ty0) * 256))
    ox, oy = x0 - tx0 * 256, y0 - ty0 * 256
    img = mosaic.crop((int(ox), int(oy), int(ox + 2 * half), int(oy + 2 * half)))
    # pixel in img -> meters E/N of origin
    to_en = lambda px, py: ((px - half) * mpp, -(py - half) * mpp)
    to_px = lambda e, n: (half + e / mpp, half - n / mpp)
    return img, to_en, to_px, mpp


def grid_en(img, to_px, radius, step=25):
    d = ImageDraw.Draw(img)
    for v in range(-int(radius) // step * step, int(radius) + 1, step):
        x, _ = to_px(v, 0); _, y = to_px(0, v)
        major = v % 100 == 0
        col = (255, 255, 0) if v == 0 else ((255, 255, 255) if major else (200, 200, 200))
        d.line([(x, 0), (x, img.height)], fill=col, width=2 if major else 1)
        d.line([(0, y), (img.width, y)], fill=col, width=2 if major else 1)
        if major or step >= 50:
            d.text((x + 3, 3), f"E{v}", fill=col, font=FONT); d.text((3, y + 2), f"N{v}", fill=col, font=FONT)
    return img


def fit(pairs):
    """pairs: [((px,py),(E,N))]. Affine if >=4 pairs, else similarity. Returns f(px,py)->(E,N), rms."""
    P = np.array([p for p, _ in pairs], float); Q = np.array([q for _, q in pairs], float)
    if len(pairs) >= 4:
        A = np.hstack([P, np.ones((len(P), 1))])
        M, *_ = np.linalg.lstsq(A, Q, rcond=None)
        f = lambda x, y: tuple(np.array([x, y, 1.0]) @ M)
        kind = "affine"
    else:  # similarity: [a -b; b a] with y flipped (pixel y grows downward, N grows upward)
        A, b = [], []
        for (x, y), (e, n) in zip(P, Q):
            A.append([x, y, 1, 0]); b.append(e)     # e = a*x + c*y + tx  (c = b_ for flip)
            A.append([-y, x, 0, 1]); b.append(n)
        # Use a full 4-dof similarity on (x, -y)
        A, b = [], []
        for (x, y), (e, n) in zip(P, Q):
            yy = -y
            A.append([x, -yy, 1, 0]); b.append(e)
            A.append([yy, x, 0, 1]); b.append(n)
        a, bb, tx, ty = np.linalg.lstsq(np.array(A, float), np.array(b, float), rcond=None)[0]
        f = lambda x, y: (a * x - bb * (-y) + tx, bb * x + a * (-y) + ty)
        kind = "similarity"
    res = [math.dist(f(*p), q) for p, q in zip(P, Q)]
    return f, kind, res


def main():
    cmd, fid = sys.argv[1], int(sys.argv[2])
    cg, f, sites = facility(fid)
    if cmd == "drawing":
        img = drawing_img(f); d = ImageDraw.Draw(img)
        for v in range(0, max(img.size), 50):
            d.line([(v, 0), (v, img.height)], fill=(255, 0, 255), width=1)
            d.line([(0, v), (img.width, v)], fill=(255, 0, 255), width=1)
            d.text((v + 2, 2), str(v), fill=(200, 0, 200), font=FONT_S); d.text((2, v + 1), str(v), fill=(200, 0, 200), font=FONT_S)
        for s in sites:
            x, y = s["x"] + ICON / 2, s["y"] + ICON / 2
            d.ellipse([x - 4, y - 4, x + 4, y + 4], fill=(255, 0, 0))
            d.text((x + 5, y - 7), s["number"].lstrip("#"), fill=(255, 0, 0), font=FONT_S)
        out = os.path.join(S, f"drawing_{fid}.png"); img.save(out); print(out, img.size, len(sites), "sites")
    elif cmd == "sat":
        radius = float(sys.argv[3]) if len(sys.argv) > 3 else 250
        z = int(sys.argv[4]) if len(sys.argv) > 4 else 18
        ce, cn = map(float, os.environ.get("CENTER", "0,0").split(","))
        clat, clon = en2ll(f["lat"], f["lon"], ce, cn)
        img, to_en0, to_px0, mpp = satellite(clat, clon, radius, z)
        to_px = lambda e, n: to_px0(e - ce, n - cn)
        grid_en(img, to_px, radius + max(abs(ce), abs(cn)), 25 if radius <= 300 else 50)
        out = os.path.join(S, f"sat_{fid}.png"); img.save(out); print(out, img.size, f"{mpp:.2f} m/px", "origin", f["lat"], f["lon"])
    elif cmd == "check":
        pairs = []
        for part in sys.argv[3].split(";"):
            if part.strip():
                a, b = part.split("=")
                pairs.append((tuple(map(float, a.split(","))), tuple(map(float, b.split(",")))))
        tf, kind, res = fit(pairs)
        print(kind, "residuals (m):", [round(r, 1) for r in res], "rms", round(math.sqrt(sum(r * r for r in res) / len(res)), 1))
        radius = float(sys.argv[4]) if len(sys.argv) > 4 else 250
        ce, cn = map(float, os.environ.get("CENTER", "0,0").split(","))
        z = int(os.environ.get("ZOOM", "18"))
        clat, clon = en2ll(f["lat"], f["lon"], ce, cn)
        img, to_en0, to_px0, mpp = satellite(clat, clon, radius, z)
        to_px = lambda e, n: to_px0(e - ce, n - cn)
        grid_en(img, to_px, radius + max(abs(ce), abs(cn)), 25 if radius <= 150 else 50)
        d = ImageDraw.Draw(img)
        for s in sites:
            e, n = tf(s["x"] + ICON / 2, s["y"] + ICON / 2)
            x, y = to_px(e, n)
            d.ellipse([x - 4, y - 4, x + 4, y + 4], fill=(0, 255, 255), outline=(0, 0, 0))
            d.text((x + 5, y - 7), s["number"].lstrip("#"), fill=(0, 255, 255), font=FONT_S)
        for p, q in pairs:
            x, y = to_px(*q); d.rectangle([x - 5, y - 5, x + 5, y + 5], outline=(255, 0, 0), width=2)
        out = os.path.join(S, f"check_{fid}.png"); img.save(out); print(out)
        # also print lat/lon for a couple of sites
        for s in sites[:2]:
            e, n = tf(s["x"] + ICON / 2, s["y"] + ICON / 2); print(s["number"], en2ll(f["lat"], f["lon"], e, n))


if __name__ == "__main__":
    main()
