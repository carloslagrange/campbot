"""Automatic georeferencing: match the roads drawn on a ReserveCalifornia section map to
OpenStreetMap roads (chamfer matching), then refine to a full affine.

  geo_auto.py FID OSM.xml [--rot A,B] [--scale S0,S1] [--hint E,N]
Writes auto_FID.png (satellite + matched drawn roads in red + sites in cyan) and auto_FID.json.
"""
import json, math, os, sys
import xml.etree.ElementTree as ET
import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage, optimize

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import geo  # reuse facility(), drawing_img(), satellite(), en2ll(), ll2en()

ROAD_TAGS = {"service", "residential", "unclassified", "tertiary", "living_street", "track"}
RES = 0.5           # m per cell for the distance map
HALF = 600          # map covers +-HALF m around the facility point
TRUNC = 12.0        # truncate distances (m) so unmatched drawn roads don't dominate


def args():
    a = {"fid": int(sys.argv[1]), "osm": sys.argv[2], "rot": (0, 360), "scale": (0.2, 0.7), "hint": None, "radius": 220,
         "bbox": None, "search": 160, "lam": 3.0}
    for i, t in enumerate(sys.argv):
        if t == "--rot": a["rot"] = tuple(map(float, sys.argv[i + 1].split(",")))
        if t == "--scale": a["scale"] = tuple(map(float, sys.argv[i + 1].split(",")))
        if t == "--hint": a["hint"] = tuple(map(float, sys.argv[i + 1].split(",")))
        if t == "--radius": a["radius"] = float(sys.argv[i + 1])
        if t == "--bbox": a["bbox"] = tuple(map(float, sys.argv[i + 1].split(",")))   # Emin,Emax,Nmin,Nmax
        if t == "--search": a["search"] = float(sys.argv[i + 1])
        if t == "--lam": a["lam"] = float(sys.argv[i + 1])
        if t == "--load": a["load"] = True
    return a


def clip(lines, bbox):
    if not bbox:
        return lines
    e0, e1, n0, n1 = bbox
    out = []
    for ln in lines:
        cur = []
        for p in ln:
            if e0 <= p[0] <= e1 and n0 <= p[1] <= n1:
                cur.append(p)
            elif len(cur) > 1:
                out.append(cur); cur = []
            else:
                cur = []
        if len(cur) > 1:
            out.append(cur)
    return out


def osm_roads(path, lat0, lon0):
    r = ET.parse(path).getroot()
    nodes = {n.get("id"): (float(n.get("lat")), float(n.get("lon"))) for n in r.iter("node")}
    lines = []
    for w in r.iter("way"):
        t = {x.get("k"): x.get("v") for x in w.iter("tag")}
        if t.get("highway") not in ROAD_TAGS:
            continue
        pts = [geo.ll2en(lat0, lon0, *nodes[nd.get("ref")]) for nd in w.iter("nd") if nd.get("ref") in nodes]
        if len(pts) > 1:
            lines.append(pts)
    return lines


def dist_map(lines):
    n = int(2 * HALF / RES)
    img = Image.new("L", (n, n), 0)
    d = ImageDraw.Draw(img)
    to = lambda e, nn: ((e + HALF) / RES, (HALF - nn) / RES)
    for ln in lines:
        d.line([to(*p) for p in ln], fill=255, width=max(1, int(3 / RES)))
    road = np.array(img) > 0
    return ndimage.distance_transform_edt(~road) * RES, road


def drawing_points(img, stride=3):
    a = np.asarray(img).astype(int)
    R, G, B = a[..., 0], a[..., 1], a[..., 2]
    mx, mn = np.maximum(np.maximum(R, G), B), np.minimum(np.minimum(R, G), B)
    # dark, low-saturation road ink (olive or grey); excludes black icons and the light-grey parking fill
    mask = (mx < 105) & (mn > 35) & (mx - mn < 40)
    ys, xs = np.nonzero(mask[::stride, ::stride])
    return np.stack([xs * stride, ys * stride], 1).astype(float), mask


def sample(D, E, N):
    """Bilinear sample of the distance map at metric coords (E, N); outside -> TRUNC."""
    col = (E + HALF) / RES
    row = (HALF - N) / RES
    v = ndimage.map_coordinates(D, [row, col], order=1, mode="constant", cval=TRUNC)
    return np.minimum(v, TRUNC)


def apply(M, P):  # M: 2x3, P: Nx2 drawing pixels -> Nx2 (E, N)
    return P @ M[:, :2].T + M[:, 2]


def sim_matrix(s, th, tx, ty, cx, cy):
    c, si = math.cos(th), math.sin(th)
    # pixel (x, y) -> metric: rotate/scale (x-cx, -(y-cy)) then translate
    A = s * np.array([[c, -si], [si, c]]) @ np.array([[1, 0], [0, -1]])
    t = np.array([tx, ty]) - A @ np.array([cx, cy])
    return np.hstack([A, t[:, None]])


def main():
    a = args()
    cg, f, sites = geo.facility(a["fid"])
    lat0, lon0 = f["lat"], f["lon"]
    D, road = dist_map(clip(osm_roads(a["osm"], lat0, lon0), a["bbox"]))
    img = geo.drawing_img(f)
    P, mask = drawing_points(img)
    cx, cy = P.mean(0)
    rng = np.random.default_rng(0)
    Ps = P[rng.choice(len(P), min(400, len(P)), replace=False)]
    print(f"drawing road points {len(P)} (using {len(Ps)}), OSM road cells {road.sum()}")

    if a.get("load"):
        Ma = np.array(json.load(open(os.path.join(geo.S, f"auto_{a['fid']}.json")))["metric"])
        render(a, Ma, P, sites, lat0, lon0, D)
        return
    # --- coarse search: rotation x scale, translation by brute force on a 2 m grid ---
    Dc = np.minimum(D[::4, ::4], TRUNC)      # 2 m cells
    nC = Dc.shape[0]
    hint = a["hint"] or (0.0, 0.0)
    search = a["search"]                       # +-m around hint for the drawing centre
    best = (1e9, None)
    scales = np.exp(np.linspace(math.log(a["scale"][0]), math.log(a["scale"][1]), 22))
    for th_deg in np.arange(a["rot"][0], a["rot"][1], 3):
        th = math.radians(th_deg)
        for s in scales:
            M = sim_matrix(s, th, 0, 0, cx, cy)
            off = apply(M, Ps)                   # metric offsets relative to centre
            # centre candidates on 2 m grid within +-search of hint
            ts = np.arange(-search, search + 1, 2.0)
            acc = np.zeros((len(ts), len(ts)))
            for e, nn in off:
                cols = ((e + hint[0] + ts + HALF) / 2).astype(int)
                rows = ((HALF - (nn + hint[1] + ts)) / 2).astype(int)
                ok_c = (cols >= 0) & (cols < nC); ok_r = (rows >= 0) & (rows < nC)
                sub = np.full((len(ts), len(ts)), TRUNC)
                sub[np.ix_(ok_r, ok_c)] = Dc[np.ix_(rows[ok_r], cols[ok_c])]
                acc += sub
            k = np.unravel_index(np.argmin(acc), acc.shape)
            cost = acc[k] / len(off)
            if cost < best[0]:
                best = (cost, (s, th, hint[0] + ts[k[1]], hint[1] + ts[k[0]]))
    s, th, tx, ty = best[1]
    print(f"coarse: cost {best[0]:.2f} m  scale {s:.3f} m/px  rot {math.degrees(th):.0f}°  centre E{tx:.0f} N{ty:.0f}")

    # --- refine: similarity, then full affine ---
    def cost_sim(v):
        return sample(D, *apply(sim_matrix(v[0], v[1], v[2], v[3], cx, cy), P).T).mean()
    v = optimize.minimize(cost_sim, [s, th, tx, ty], method="Nelder-Mead", options={"xatol": 1e-4, "fatol": 1e-4, "maxiter": 4000}).x
    M = sim_matrix(*v, cx, cy)

    def cost_aff(m):
        M2 = m.reshape(2, 3)
        sx_, sy_ = np.linalg.norm(M2[:, 0]), np.linalg.norm(M2[:, 1])
        sh = np.dot(M2[:, 0], M2[:, 1]) / (sx_ * sy_)
        # penalise skew and unequal axis scales: drawings are stylised but not sheared
        return sample(D, *apply(M2, P).T).mean() + a["lam"] * (sh ** 2 + math.log(sx_ / sy_) ** 2)
    res = optimize.minimize(cost_aff, M.ravel(), method="Powell", options={"xtol": 1e-5, "ftol": 1e-5, "maxiter": 20000})
    Ma = res.x.reshape(2, 3)
    dist = sample(D, *apply(Ma, P).T)
    sx, sy = np.linalg.norm(Ma[:, 0]), np.linalg.norm(Ma[:, 1])
    shear = abs(np.dot(Ma[:, 0], Ma[:, 1]) / (sx * sy))
    print(f"similarity cost {cost_sim(v):.2f} m -> affine cost {res.fun:.2f} m | "
          f"x-scale {sx:.3f} y-scale {sy:.3f} m/px, shear {shear:.3f} | "
          f"drawn road within 3 m of OSM: {100 * (dist < 3).mean():.0f}%  within 6 m: {100 * (dist < 6).mean():.0f}%")

    render(a, Ma, P, sites, lat0, lon0, D)
    k_lat, k_lon = 1 / 111320, 1 / (111320 * math.cos(math.radians(lat0)))
    G = np.vstack([Ma[1] * k_lat, Ma[0] * k_lon])
    G[0, 2] += lat0; G[1, 2] += lon0
    json.dump({"facility_id": a["fid"], "geo": G.round(10).tolist(), "metric": Ma.tolist(), "cost": round(res.fun, 2),
               "within3": round(float((dist < 3).mean()), 3)}, open(os.path.join(geo.S, f"auto_{a['fid']}.json"), "w"))


def render(a, Ma, P, sites, lat0, lon0, D):
    sites_xy = np.array([[x["x"] + geo.ICON / 2, x["y"] + geo.ICON / 2] for x in sites])
    S_en = apply(Ma, sites_xy)
    ce, cn = S_en.mean(0)
    clat, clon = geo.en2ll(lat0, lon0, ce, cn)
    sat, _, to_px0, mpp = geo.satellite(clat, clon, a["radius"], 19)
    to_px = lambda e, n: to_px0(e - ce, n - cn)
    over = sat.convert("RGBA")
    layer = Image.new("RGBA", over.size, (0, 0, 0, 0))
    dr = ImageDraw.Draw(layer)
    for e, n in apply(Ma, P[::2]):
        x, y = to_px(e, n); dr.ellipse([x - 1.5, y - 1.5, x + 1.5, y + 1.5], fill=(255, 50, 50, 200))
    for (e, n), st in zip(S_en, sites):
        x, y = to_px(e, n)
        dr.ellipse([x - 5, y - 5, x + 5, y + 5], fill=(0, 255, 255, 230), outline=(0, 0, 0, 255))
        dr.text((x + 6, y - 7), st["number"].lstrip("#"), fill=(0, 255, 255, 255), font=geo.FONT_S)
    out = Image.alpha_composite(over, layer).convert("RGB")
    out.save(os.path.join(geo.S, f"auto_{a['fid']}.png"))
    print("wrote", os.path.join(geo.S, f"auto_{a['fid']}.png"))



if __name__ == "__main__":
    main()
