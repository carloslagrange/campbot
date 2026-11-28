/* Aerial view: a stylised 3D model of a campground, seen from a virtual camera over the water (from the
   south for inland parks, whose scene has a `water` field).
   Scene data comes from scene/<campground>.{json,bin,jpg} (tools/scene/build_scene.py): lidar terrain,
   ground colours and planting from aerial photos, mapped roads and buildings. Booked sites have a
   tent, RV or lit-out cottage on them; open sites are empty pads with a glowing ring and a callout. */
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

const EXAG = 1.12;      // slight vertical exaggeration, so bluffs read from above
const SEA = 0.7;        // lidar heights are measured from a datum about this far below mean sea level
const MARGIN = 90;      // grid cells of surroundings added past the mapped area (fades into haze)
const PITCH = 0.62;     // camera elevation, radians
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
const files = new Map();
let view = null;

const THEMES = {
  light: {
    sky: 0xcfe3ee, fog: [1500, 4200], sun: 0xfff0d2, sunI: 2.7, sunDir: [-0.55, 0.75, 0.35], hemi: [0xdcecff, 0x8f7e5c, 1.15], exposure: 1.0,
    land: "#9d9a6a", sand: "#e4d3a7", wet: "#bfa97e", bluff: "#b8925f", grass: "#7f9b53", scrub: "#737d4a", parking: "#8d8c87",
    road: "#6c6d6d", edge: "#cfc6ab", lane: "#e9d37a", path: "#cbb68d", ballast: "#8b8074", rail: "#4a443f", dirt: "#c3a77c", pad: "#d8c29a",
    shallow: 0x4fb8b4, deep: 0x14587e, foam: 0xf4fbff, walls: [0xf0e8da, 0xd9c7ab, 0xc9d3d6, 0xe7d4c0, 0xdfe0da], roofs: [0xa65a42, 0x77685c, 0x5d6b74, 0xb7a58c],
    leaf: [0x56753a, 0x6b8744, 0x45653a], shrub: [0x6f7c45, 0x87884f, 0x5d7041, 0x9a8d58], palm: 0x4f7d3a, glow: 0x1fae6a, night: false, zenith: 0x8fbfe6, stair: 0xe6d9bd, handrail: 0x7a5a3c,
    boulders: [0x8d8374, 0x6f675c, 0xa39782, 0x5c574f], lake: [0x4f8f86, 0x1f4f55], forest: 0x66794a,
  },
  dark: {
    sky: 0x22365a, fog: [1300, 3800], sun: 0xffb283, sunI: 1.5, sunDir: [-0.75, 0.55, 0.3], hemi: [0x93b0ec, 0x57545c, 2.3], exposure: 1.3,
    land: "#55583f", sand: "#8d7f66", wet: "#6b6050", bluff: "#6d553e", grass: "#43583a", scrub: "#3c4a30", parking: "#45474c",
    road: "#33363c", edge: "#6f6a5c", lane: "#9c8a4c", path: "#75684f", ballast: "#4c4743", rail: "#262321", dirt: "#6f5f48", pad: "#85725a",
    shallow: 0x1d5566, deep: 0x07192f, foam: 0x9fb8cf, walls: [0x8d867c, 0x756a5b, 0x667078, 0x86766a, 0x787a76], roofs: [0x4f2e27, 0x3a342f, 0x2c353c, 0x564d42],
    leaf: [0x2b4026, 0x344a2a, 0x233726], shrub: [0x374025, 0x45452b, 0x2e3a24, 0x4c472f], palm: 0x2a4527, glow: 0x4dffa6, night: true, zenith: 0x070d1f, dusk: "#8087a8", stair: 0xb7a98c, handrail: 0x6b5238,
    boulders: [0x565049, 0x433f3a, 0x625b50, 0x383532], lake: [0x1f4a49, 0x0a2027], forest: 0x2f3b2a,
  },
};

function rng(seed) {
  let a = [...seed].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) | 0, 7) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function loadScene(id) {
  if (!files.has(id)) {
    const [park, version] = id.split("@");  // a rebuilt scene has a new version, so it is loaded afresh
    const url = (ext) => `scene/${encodeURIComponent(park)}.${ext}?v=${version || ""}`;
    const get = (ext) => fetch(url(ext)).then((r) => {
      if (!r.ok) throw new Error("No aerial model for this park yet. See tools/scene/README.md.");
      return r;
    });
    const photo = () => new Promise((resolve, reject) => {
      const im = new Image();
      im.onload = () => resolve(im);
      im.onerror = () => reject(new Error("Ground image unavailable."));
      im.src = url("jpg");
    });
    const p = Promise.all([get("json").then((r) => r.json()), get("bin").then((r) => r.arrayBuffer()), photo()])
      .then(([S, buffer, ground]) => {
        const cells = new Int16Array(buffer), n = S.grid.nx * S.grid.ny;
        if (cells.length !== n * 2) throw new Error("Aerial model data is incomplete.");
        S.grid.h = Float32Array.from({ length: n }, (_, i) => cells[i * 2] / 10);
        S.grid.shore = Float32Array.from({ length: n }, (_, i) => cells[i * 2 + 1] / 10);
        S.ground = ground;
        return S;
      });
    p.catch(() => files.delete(id));
    files.set(id, p);
  }
  return files.get(id);
}

// ---------- terrain ----------
function terrain(S) {
  const { nx, ny, h, shore } = S.grid, [x0, y0, x1, y1] = S.bounds;
  const dx = (x1 - x0) / (nx - 1), dy = (y1 - y0) / (ny - 1);
  const clamp = (v, hi) => Math.max(0, Math.min(hi, v));
  const cell = (i, j) => clamp(Math.round(j), ny - 1) * nx + clamp(Math.round(i), nx - 1);
  const level = (k) => {
    const d = shore[k];
    if (d < 0) return -Math.min(7, 0.35 - d * 0.1);
    return Math.max(0.2, Math.min((h[k] - SEA) * EXAG, 0.25 + d * 2.2));  // meet the waterline without spikes
  };
  const bilinear = (x, y, f) => {
    const u = clamp((x - x0) / dx, nx - 1.001), v = clamp((y - y0) / dy, ny - 1.001);
    const i = Math.floor(u), j = Math.floor(v), a = u - i, b = v - j, k = j * nx + i;
    return (f(k) * (1 - a) + f(k + 1) * a) * (1 - b) + (f(k + nx) * (1 - a) + f(k + nx + 1) * a) * b;
  };
  return {
    nx, ny, dx, dy, x0, y0, x1, y1, cell, level,
    height: (x, y) => bilinear(x, y, level),
    shore: (x, y) => bilinear(x, y, (k) => shore[k]),
  };
}

// The ground is painted onto a canvas (soil, sand, roads, rail, site pads) and draped on the terrain.
function groundTexture(S, T, C, sites, rand) {
  const W = S.ground.naturalWidth, H = S.ground.naturalHeight, k = W / (T.x1 - T.x0);
  const cv = document.createElement("canvas"); cv.width = W; cv.height = H;
  const g = cv.getContext("2d");
  g.drawImage(S.ground, 0, 0);
  const P = (p) => [(p[0] - T.x0) * k, (T.y1 - p[1]) * k];
  const trace = (pts, close) => { g.beginPath(); pts.forEach((p, i) => g[i ? "lineTo" : "moveTo"](...P(p))); if (close) g.closePath(); };
  const stroke = (pts, width, color, dash) => { trace(pts); g.strokeStyle = color; g.lineWidth = width * k; g.setLineDash((dash || []).map((v) => v * k)); g.stroke(); };
  g.lineJoin = "round"; g.lineCap = "round";
  // A little worn soil under each campsite.
  sites.forEach((s) => {
    const [x, y] = P([s.e, s.n]), r = 7 * k, grad = g.createRadialGradient(x, y, 0, x, y, r);
    grad.addColorStop(0, C.dirt + "b0"); grad.addColorStop(0.55, C.dirt + "70"); grad.addColorStop(1, C.dirt + "00");
    g.fillStyle = grad; g.fillRect(x - r, y - r, r * 2, r * 2);
  });
  const foot = new Set(["footway", "path", "steps", "pedestrian", "track"]);  // steps are modelled in 3D (stairways)
  S.roads.filter((r) => foot.has(r.k) && r.k !== "steps").forEach((r) => stroke(r.p, r.w, C.path));
  const cars = S.roads.filter((r) => !foot.has(r.k)).sort((a, b) => a.w - b.w);
  cars.forEach((r) => stroke(r.p, r.w * 0.92 + 0.9, C.edge));
  cars.forEach((r) => stroke(r.p, r.w * 0.92, C.road));
  cars.filter((r) => r.w >= 9).forEach((r) => stroke(r.p, 0.35, C.lane, r.w >= 15 ? null : [4, 5]));
  S.rails.forEach((p) => { stroke(p, 6, C.ballast); stroke(p, 2.6, C.rail, [0.5, 1.1]); stroke(p, 1.9, C.rail); stroke(p, 1.3, C.ballast); });
  sites.forEach((s) => {
    if (s.kind === "cottage") return;
    g.save(); g.translate(...P([s.e, s.n])); g.rotate(-s.heading);
    g.fillStyle = C.pad; g.beginPath(); g.roundRect(-3.6 * k, -2.6 * k, 7.2 * k, 5.2 * k, 1.2 * k); g.fill();
    g.restore();
  });
  // Grain, so the ground doesn't look like flat paint.
  for (let i = 0; i < 45000; i++) {
    g.fillStyle = rand() < 0.5 ? "rgba(0,0,0,.06)" : "rgba(255,248,225,.06)";
    const s = 1 + rand() * 2; g.fillRect(rand() * W, rand() * H, s, s);
  }
  if (C.night) { g.globalCompositeOperation = "multiply"; g.fillStyle = C.dusk; g.fillRect(0, 0, W, H); g.globalCompositeOperation = "source-over"; }
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8;
  return tex;
}

function terrainMesh(T, tex) {
  const axis = (n) => [
    ...Array.from({ length: MARGIN }, (_, i) => (i - MARGIN) * 2.4),
    ...Array.from({ length: n }, (_, i) => i),
    ...Array.from({ length: MARGIN }, (_, i) => n - 1 + (i + 1) * 2.4),
  ];
  const cols = axis(T.nx), rows = axis(T.ny), w = cols.length, h = rows.length;
  const pos = new Float32Array(w * h * 3), uv = new Float32Array(w * h * 2), index = new Uint32Array((w - 1) * (h - 1) * 6);
  const m = (v) => { const p = Math.abs(v) % 2; return p > 1 ? 2 - p : p; };  // mirror the paint outward
  let t = 0;
  for (let b = 0; b < h; b++) for (let a = 0; a < w; a++) {
    const i = cols[a], j = rows[b], n = b * w + a;
    pos.set([T.x0 + i * T.dx, T.level(T.cell(i, j)), -(T.y0 + j * T.dy)], n * 3);
    uv.set([m(i / (T.nx - 1)), m(j / (T.ny - 1))], n * 2);
    if (a < w - 1 && b < h - 1) { index.set([n, n + 1, n + w, n + 1, n + w + 1, n + w], t); t += 6; }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  geo.setIndex(new THREE.BufferAttribute(index, 1)); geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ map: tex, roughness: 0.96 }));
  mesh.receiveShadow = mesh.castShadow = true;
  return mesh;
}

// Boulders where the photos show rock along the water.
function boulders(S, T, C) {
  const inst = new THREE.InstancedMesh(new THREE.DodecahedronGeometry(1, 0), flat(0xffffff), S.rocks.length);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), color = new THREE.Color();
  S.rocks.forEach(([x, y, s], i) => {
    q.setFromEuler(e.set((x * 3.1) % 0.6, (y * 1.7) % 6.28, (x * y) % 0.5));
    m.compose(new THREE.Vector3(x, Math.max(-0.15, T.height(x, y)), -y), q, new THREE.Vector3(s, s * 0.6, s));
    inst.setMatrixAt(i, m);
    inst.setColorAt(i, color.setHex(C.boulders[i % C.boulders.length]));
  });
  inst.castShadow = inst.receiveShadow = true;
  return inst;
}

// Ocean: depth colour and breaking surf lines follow the real distance to the coastline.
function water(S, T, C) {
  const data = new Uint8Array(T.nx * T.ny * 4);
  S.grid.shore.forEach((d, i) => data.set([Math.round(((d + 250) / 500) * 255), 0, 0, 255], i * 4));
  const shore = new THREE.DataTexture(data, T.nx, T.ny);
  shore.magFilter = shore.minFilter = THREE.LinearFilter; shore.needsUpdate = true;
  const uniforms = {
    shore: { value: shore }, time: { value: 0 }, box: { value: new THREE.Vector4(T.x0, T.y0, T.x1 - T.x0, T.y1 - T.y0) },
    shallow: { value: new THREE.Color(C.shallow) }, deep: { value: new THREE.Color(C.deep) }, foam: { value: new THREE.Color(C.foam) },
    sky: { value: new THREE.Color(C.sky) }, sunColor: { value: new THREE.Color(C.sun) }, sunDir: { value: new THREE.Vector3(...C.sunDir).normalize() },
    fogRange: { value: new THREE.Vector2(...C.fog) },
    lake: { value: S.water ? 1 : 0 }, land: { value: new THREE.Color(C.forest) },
  };
  const mat = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: `varying vec3 w; void main(){ w=(modelMatrix*vec4(position,1.)).xyz; gl_Position=projectionMatrix*viewMatrix*vec4(w,1.); }`,
    fragmentShader: `
      uniform sampler2D shore; uniform float time; uniform vec4 box; uniform vec3 shallow, deep, foam, sky, sunColor, sunDir; uniform vec2 fogRange;
      uniform float lake; uniform vec3 land; varying vec3 w;
      float hash(vec2 p){ return fract(sin(dot(p,vec2(41.3,289.1)))*43758.5453); }
      float noise(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.-2.*f);
        return mix(mix(hash(i),hash(i+vec2(1,0)),f.x), mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x), f.y); }
      float swell(vec2 p){ return noise(p*.07+vec2(time*.16,time*.05))*.65 + noise(p*.21-vec2(time*.09,time*.22))*.35; }
      void main(){
        vec2 en=vec2(w.x,-w.z);
        float edgeDist=texture2D(shore, clamp((en-box.xy)/box.zw,0.,1.)).r*500.-250.;
        float d=max(0., -edgeDist);
        float h=swell(en);
        vec3 n=normalize(vec3((h-swell(en+vec2(1.5,0.)))*1.6, 1., (h-swell(en-vec2(0.,1.5)))*1.6));
        vec3 view=normalize(cameraPosition-w);
        vec3 c=mix(shallow, deep, smoothstep(0.,150.,d+h*30.));
        c=mix(c, sky, pow(1.-max(dot(n,view),0.),3.)*.75);
        c+=sunColor*pow(max(dot(reflect(-sunDir,n),view),0.),90.)*.7;
        float wob=noise(en*.09)*9.;
        float lines=smoothstep(.72,.98,sin((d+wob)*.27+time*1.35))*(1.-smoothstep(8.,62.,d))*smoothstep(.25,.7,noise(en*.13+time*.2));
        float edge=1.-smoothstep(0.,6.+3.*sin(time*.9+en.x*.05),d);
        c=mix(c, foam, clamp(lines+edge*(.55+.45*noise(en*.6+time)),0.,1.)*(1.-lake));
        vec2 uv=(en-box.xy)/box.zw;
        if(lake>.5 && edgeDist>0. && (uv.x<0.||uv.x>1.||uv.y<0.||uv.y>1.)) c=land;
        c=mix(c, sky, smoothstep(fogRange.x,fogRange.y,distance(cameraPosition,w)));
        gl_FragColor=vec4(c,1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const span = Math.max(T.x1 - T.x0, T.y1 - T.y0) + 2 * MARGIN * T.dx;
  if (S.water) {  // lake water: darker and greener than the ocean
    uniforms.shallow.value.setHex(C.lake[0]); uniforms.deep.value.setHex(C.lake[1]);
  }
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(span * 1.6, span * 1.6), mat);
  mesh.rotation.x = -Math.PI / 2;
  // The plane stops where the terrain does on land, so it only ever shows through at sea.
  return { mesh, uniforms };
}

// ---------- props ----------
const flat = (color, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.85, flatShading: true, ...extra });
const part = (geo, x = 0, y = 0, z = 0) => { geo.translate(x, y, z); return geo.index ? geo.toNonIndexed() : geo; };

function buildings(S, T, C, skip, rand) {
  const pos = [], col = [], lights = [], color = new THREE.Color();
  const push = (pts, hex, shade = 1) => { color.setHex(hex).multiplyScalar(shade); pts.forEach((p) => { pos.push(...p); col.push(color.r, color.g, color.b); }); };
  S.buildings.forEach((b) => {
    let p = b.p;
    const cx = p.reduce((a, q) => a + q[0], 0) / p.length, cy = p.reduce((a, q) => a + q[1], 0) / p.length;
    if (T.shore(cx, cy) < 3 || skip.some((s) => Math.hypot(s.e - cx, s.n - cy) < 8)) return;
    const area = p.reduce((a, q, i) => { const r = p[(i + 1) % p.length]; return a + q[0] * r[1] - r[0] * q[1]; }, 0) / 2;
    if (area < 0) p = p.slice().reverse();
    const base = Math.min(...p.map((q) => T.height(q[0], q[1]))) - 0.4, top = base + b.h + 0.4;
    const wall = C.walls[Math.floor(rand() * C.walls.length)];
    const roof = b.c ? new THREE.Color(`#${b.c}`).multiplyScalar(C.night ? 0.45 : 1).getHex() : C.roofs[0];
    p.forEach((q, i) => {
      const r = p[(i + 1) % p.length];
      const A = [q[0], base, -q[1]], B = [r[0], base, -r[1]], Ct = [r[0], top, -r[1]], D = [q[0], top, -q[1]];
      push([A, B, Ct, A, Ct, D], wall);
      const len = Math.hypot(r[0] - q[0], r[1] - q[1]);
      if (C.night && len > 3 && rand() < 0.3) {  // a lit window
        const t = 0.2 + rand() * 0.5, out = 0.08, ox = ((r[1] - q[1]) / len) * out, oy = (-(r[0] - q[0]) / len) * out;
        const at = (f, y) => [q[0] + (r[0] - q[0]) * f + ox, base + y, -(q[1] + (r[1] - q[1]) * f + oy)];
        const f2 = t + 1.3 / len;
        lights.push(...at(t, 1.2), ...at(f2, 1.2), ...at(f2, 2.4), ...at(t, 1.2), ...at(f2, 2.4), ...at(t, 2.4));
      }
    });
    if (p.length <= 6 && Math.abs(area) < 420) {  // pitched roof for house-sized footprints
      const peak = [cx, top + 1.9, -cy];
      p.forEach((q, i) => { const r = p[(i + 1) % p.length]; push([[q[0], top, -q[1]], [r[0], top, -r[1]], peak], roof, i % 2 ? 1 : 0.84); });
    } else {
      const tris = THREE.ShapeUtils.triangulateShape(p.map((q) => new THREE.Vector2(q[0], q[1])), []);
      tris.forEach((t) => push(t.map((i) => [p[i][0], top, -p[i][1]]), roof, 1.1));
    }
  });
  const group = new THREE.Group();
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, side: THREE.DoubleSide }));
  mesh.castShadow = mesh.receiveShadow = true;
  group.add(mesh);
  if (lights.length) {
    const lg = new THREE.BufferGeometry();
    lg.setAttribute("position", new THREE.Float32BufferAttribute(lights, 3));
    group.add(new THREE.Mesh(lg, new THREE.MeshBasicMaterial({ color: 0xffd38a, side: THREE.DoubleSide })));
  }
  return group;
}

// Stairways (mapped as steps): a flight of treads with a handrail on each side.
function stairways(S, T, C) {
  const treads = [], rails = [], WIDTH = 3, GAP = 1.05;
  const piece = (list, w, h, d, x, y, z, yaw, pitch = 0) => {
    const g = new THREE.BoxGeometry(w, h, d);
    g.rotateX(pitch); g.rotateY(yaw); g.translate(x, y, z);
    list.push(g);
  };
  S.roads.filter((r) => r.k === "steps").forEach((r) => {
    for (let i = 1; i < r.p.length; i++) {
      const [ax, ay] = r.p[i - 1], [bx, by] = r.p[i], len = Math.hypot(bx - ax, by - ay);
      if (len < 0.5) continue;
      const n = Math.ceil(len / GAP), ux = (bx - ax) / len, uy = (by - ay) / len, yaw = Math.atan2(ux, -uy);
      const top = (t, side) => {  // tread height: clear of the ground across the whole width
        const x = ax + (bx - ax) * t, y = ay + (by - ay) * t;
        return Math.max(...[-1, 0, 1].map((k) => T.height(x - uy * k * WIDTH / 2, y + ux * k * WIDTH / 2))) + 0.55;
      };
      for (let k = 0; k < n; k++) {
        const t = (k + 0.5) / n;
        piece(treads, WIDTH, 0.9, (len / n) * 0.68, ax + (bx - ax) * t, top(t) - 0.45, -(ay + (by - ay) * t), yaw);
      }
      const spans = Math.ceil(len / 4);
      for (let k = 0; k < spans; k++) {
        const t0 = k / spans, t1 = (k + 1) / spans, h0 = top(t0), h1 = top(t1), run = len / spans, t = (t0 + t1) / 2;
        [-1, 1].forEach((side) => {
          const ox = -uy * side * (WIDTH / 2 + 0.1), oy = ux * side * (WIDTH / 2 + 0.1);
          piece(rails, 0.22, 0.22, Math.hypot(run, h1 - h0), ax + (bx - ax) * t + ox, (h0 + h1) / 2 + 1.1, -(ay + (by - ay) * t + oy), yaw, -Math.atan2(h1 - h0, run));
          piece(rails, 0.22, 1.4, 0.22, ax + (bx - ax) * t0 + ox, h0 + 0.5, -(ay + (by - ay) * t0 + oy), yaw);
        });
      }
    }
  });
  const group = new THREE.Group();
  [[treads, C.stair], [rails, C.handrail]].forEach(([list, color]) => {
    if (!list.length) return;
    const mesh = new THREE.Mesh(mergeGeometries(list), flat(color));
    list.forEach((g) => g.dispose());
    mesh.castShadow = mesh.receiveShadow = true;
    group.add(mesh);
  });
  return group;
}

function vegetation(S, T, C, sites, rand) {
  // A mask of roads, rail, parking and buildings keeps plants off them.
  const res = 1.5, w = Math.ceil((T.x1 - T.x0) / res), h = Math.ceil((T.y1 - T.y0) / res);
  const cv = document.createElement("canvas"); cv.width = w; cv.height = h;
  const g = cv.getContext("2d", { willReadFrequently: true });
  const P = (p) => [(p[0] - T.x0) / res, (T.y1 - p[1]) / res];
  const trace = (pts) => { g.beginPath(); pts.forEach((p, i) => g[i ? "lineTo" : "moveTo"](...P(p))); };
  g.strokeStyle = g.fillStyle = "#fff"; g.lineCap = "round";
  S.roads.forEach((r) => { trace(r.p); g.lineWidth = (r.w + 3) / res; g.stroke(); });
  S.rails.forEach((p) => { trace(p); g.lineWidth = 9 / res; g.stroke(); });
  S.buildings.forEach((b) => { trace(b.p); g.closePath(); g.lineWidth = 3 / res; g.fill(); g.stroke(); });
  const mask = g.getImageData(0, 0, w, h).data;
  const blocked = (x, y) => { const i = Math.floor((x - T.x0) / res), j = Math.floor((T.y1 - y) / res); return i < 0 || j < 0 || i >= w || j >= h || mask[(j * w + i) * 4 + 3] > 100; };
  const bucket = new Map(), key = (x, y) => `${Math.floor(x / 20)},${Math.floor(y / 20)}`;
  sites.forEach((s) => { const k = key(s.e, s.n); (bucket.get(k) || bucket.set(k, []).get(k)).push(s); });
  const siteDist = (x, y) => {
    let best = 99;
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) (bucket.get(key(x + a * 20, y + b * 20)) || []).forEach((s) => (best = Math.min(best, Math.hypot(s.e - x, s.n - y))));
    return best;
  };
  const spots = { tree: [], palm: [], shrub: [] };
  const clear = (x, y) => !blocked(x, y) && siteDist(x, y) > 5.5;
  S.trees.forEach(([x, y]) => { if (siteDist(x, y) > 5) spots[rand() < (S.water ? 0 : 0.3) ? "palm" : "tree"].push([x, y, 1]); });
  S.plants.tree.forEach(([x, y, s]) => { if (clear(x, y)) spots[rand() < (S.water ? 0 : 0.05) ? "palm" : "tree"].push([x, y, s]); });
  S.plants.shrub.forEach((p) => { if (clear(p[0], p[1])) spots.shrub.push(p); });
  const group = new THREE.Group(), m = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), color = new THREE.Color();
  const place = (geo, mat, list, colors) => {
    if (!list.length) return;
    const inst = new THREE.InstancedMesh(geo, mat, list.length);
    list.forEach(([x, y, s], i) => {
      m.compose(new THREE.Vector3(x, T.height(x, y) - 0.15, -y), q.setFromAxisAngle(up, (x * 7.3 + y) % 6.28), new THREE.Vector3(s, s, s));
      inst.setMatrixAt(i, m);
      if (colors) inst.setColorAt(i, color.setHex(colors[i % colors.length]));
    });
    inst.castShadow = inst.receiveShadow = true;
    group.add(inst);
  };
  const trunk = flat(0x6b4f37);
  place(part(new THREE.CylinderGeometry(0.2, 0.32, 2.4, 5), 0, 1.2, 0), trunk, spots.tree);
  place(mergeGeometries([part(new THREE.IcosahedronGeometry(1.9, 0), 0, 3.4, 0), part(new THREE.IcosahedronGeometry(1.3, 0), 1.1, 2.9, 0.5),
    part(new THREE.IcosahedronGeometry(1.15, 0), -0.7, 4.3, -0.4)]), flat(0xffffff), spots.tree, C.leaf);
  place(part(new THREE.CylinderGeometry(0.16, 0.28, 6.4, 5), 0, 3.2, 0), flat(0x8a6e4e), spots.palm);
  const fronds = Array.from({ length: 7 }, (_, i) => {
    const f = new THREE.ConeGeometry(0.5, 3.1, 3);
    f.scale(1, 1, 0.18); f.rotateZ(-Math.PI / 2 - 0.35); f.translate(1.4, 0, 0); f.rotateY((i / 7) * Math.PI * 2);
    return part(f, 0, 6.5, 0);
  });
  place(mergeGeometries(fronds), flat(C.palm), spots.palm);
  const bush = new THREE.IcosahedronGeometry(1, 0); bush.scale(1, 0.62, 1);
  place(part(bush, 0, 0.45, 0), flat(0xffffff), spots.shrub, C.shrub);
  // Woodland away from the campsites (inland parks): one low-poly crown each and no cast shadow, so
  // tens of thousands stay cheap to draw.
  const woods = (S.plants.canopy || []).filter(([x, y]) => clear(x, y));
  if (woods.length) {
    const crown = new THREE.IcosahedronGeometry(1, 0); crown.scale(3.5, 3, 3.5);
    const inst = new THREE.InstancedMesh(part(crown, 0, 2.4, 0), flat(0xffffff), woods.length);
    woods.forEach(([x, y, s, light], i) => {
      m.compose(new THREE.Vector3(x, T.height(x, y) - 0.4, -y), q.setFromAxisAngle(up, (x * 7.3 + y) % 6.28), new THREE.Vector3(s, s, s));
      inst.setMatrixAt(i, m);
      inst.setColorAt(i, color.setHex(C.leaf[i % C.leaf.length]).multiplyScalar(light));
    });
    inst.receiveShadow = true;
    group.add(inst);
  }
  return group;
}

const GEAR = [0xe4572e, 0x2f80c9, 0xf2b134, 0x7a5cc7, 0x2e9e83, 0xd94f70];
function siteProps(s, C, mats) {
  const group = new THREE.Group(), r = rng(s.key);
  const add = (geo, mat, x = 0, y = 0, z = 0, ry = 0) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.rotation.y = ry; m.castShadow = true; group.add(m); return m; };
  const box = (w, h, d) => new THREE.BoxGeometry(w, h, d);
  const booked = s.state === "booked";
  if (s.kind === "cottage") {
    const wall = mats(C.walls[Math.floor(r() * C.walls.length)]);
    add(box(7, 3, 5), wall, 0, 1.5, 0);
    const roof = new THREE.ConeGeometry(5.2, 2.2, 4); roof.rotateY(Math.PI / 4); roof.scale(1.08, 1, 0.8);
    add(roof, mats([0x3f7f93, 0xa9533f, 0x5f7f63][Math.floor(r() * 3)]), 0, 4.1, 0);
    add(box(7.6, 0.3, 1.8), mats(0xb08a5e), 0, 0.35, 3.3);
    const lit = !booked || C.night;
    const pane = lit ? mats.lamp(booked ? 0xffd38a : C.glow) : mats(0x39454d);
    [-2.2, 0, 2.2].forEach((x) => add(box(1.2, 1.1, 0.12), pane, x, 1.55, 2.52));
    return group;
  }
  // Shared furniture: a picnic table and a fire ring.
  add(box(2, 0.14, 0.9), mats(0x9a7048), -2.1, 0.82, 1.5); add(box(2, 0.1, 0.35), mats(0x9a7048), -2.1, 0.5, 2.15);
  add(box(0.16, 0.8, 0.7), mats(0x6d4d31), -2.8, 0.4, 1.5); add(box(0.16, 0.8, 0.7), mats(0x6d4d31), -1.4, 0.4, 1.5);
  const ring = add(new THREE.TorusGeometry(0.55, 0.16, 5, 10), mats(0x55504a), 0.2, 0.15, 2.1); ring.rotation.x = Math.PI / 2;
  if (!booked) return group;
  if (C.night && r() < 0.7) {
    add(new THREE.ConeGeometry(0.3, 0.8, 5), mats.lamp(0xff9a3c), 0.2, 0.5, 2.1).userData.flame = r() * 6;
    const halo = new THREE.Mesh(new THREE.CircleGeometry(2.6, 20), mats.halo());
    halo.rotation.x = -Math.PI / 2; halo.position.set(0.2, 0.22, 2.1); group.add(halo);
  }
  if (s.kind === "rv") {
    const body = new THREE.CapsuleGeometry(1.15, 3.2, 3, 8); body.rotateZ(Math.PI / 2); body.scale(1, 0.95, 1);
    add(body, mats(r() < 0.25 ? 0xc9ced3 : 0xf3f1ea), -0.3, 1.75, -0.9);
    add(box(3.6, 0.28, 2.34), mats(GEAR[Math.floor(r() * GEAR.length)]), -0.3, 1.35, -0.9);
    const pane = C.night ? mats.lamp(0xffd38a) : mats(0x2e3d49);
    [-1.5, 0.5].forEach((x) => add(box(0.9, 0.55, 2.38), pane, x, 2.05, -0.9));
    [-1.2, 0.6].forEach((x) => { const w = new THREE.CylinderGeometry(0.45, 0.45, 2.5, 10); w.rotateX(Math.PI / 2); add(w, mats(0x1c1c1e), x, 0.5, -0.9); });
    if (r() < 0.6) add(box(2.6, 0.08, 1.7), mats(GEAR[Math.floor(r() * GEAR.length)]), -0.3, 2.55, 0.9).rotation.x = 0.16;
  } else {
    const color = GEAR[Math.floor(r() * GEAR.length)];
    const dome = new THREE.SphereGeometry(1.75, 8, 5, 0, Math.PI * 2, 0, Math.PI / 2); dome.scale(1.2, 0.95, 1);
    const cloth = C.night ? mats.glowing(color) : mats(color);
    add(dome, cloth, -0.5, 0.1, -0.9, r() - 0.5);
    add(box(0.9, 0.95, 0.12), mats(0x242a30), -0.5, 0.55, 0.82);
  }
  if (r() < 0.55) {  // parked car
    const paint = mats([0xb03a2e, 0x2f4b66, 0xd9d9d6, 0x3b3f44, 0x6f8466][Math.floor(r() * 5)]);
    add(box(1.9, 0.75, 4), paint, 2.9, 0.85, -0.2); add(box(1.75, 0.65, 2), paint, 2.9, 1.5, -0.45);
    add(box(1.8, 0.42, 1.7), mats(0x25333d), 2.9, 1.52, -0.45);
    [-1.3, 1.3].forEach((z) => { const w = new THREE.CylinderGeometry(0.42, 0.42, 2.05, 10); w.rotateZ(Math.PI / 2); add(w, mats(0x1c1c1e), 2.9, 0.45, z - 0.2); });
  }
  return group;
}

function marker(s, C) {
  const g = new THREE.Group(), all = s.state === "open";
  const color = new THREE.Color(C.glow);
  const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.95, depthWrite: false, side: THREE.DoubleSide });
  const radius = s.kind === "cottage" ? 6 : 4.4;
  const arcs = all ? 1 : 8;
  for (let i = 0; i < arcs; i++) {
    const ring = new THREE.Mesh(new THREE.RingGeometry(radius - 0.65, radius, all ? 48 : 5, 1, (i / arcs) * Math.PI * 2, all ? Math.PI * 2 : (Math.PI * 2) / arcs * 0.6), mat);
    ring.rotation.x = -Math.PI / 2; ring.position.y = 0.45; g.add(ring);
  }
  if (all) {
    const disc = new THREE.Mesh(new THREE.CircleGeometry(radius - 0.65, 36), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: C.night ? 0.28 : 0.35, depthWrite: false }));
    disc.rotation.x = -Math.PI / 2; disc.position.y = 0.4; g.add(disc);
    const beam = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, 7, 32, 1, true), new THREE.ShaderMaterial({
      uniforms: { c: { value: color }, a: { value: C.night ? 0.5 : 0.4 } }, transparent: true, depthWrite: false, side: THREE.DoubleSide,
      vertexShader: "varying vec2 v; void main(){ v=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }",
      fragmentShader: "uniform vec3 c; uniform float a; varying vec2 v; void main(){ gl_FragColor=vec4(c, a*pow(1.-v.y,2.)); \n#include <colorspace_fragment>\n }",
    }));
    beam.position.y = 3.9; g.add(beam);
  }
  return g;
}

function materialCache() {
  const cache = new Map();
  const get = (key, make) => cache.get(key) || cache.set(key, make()).get(key);
  const mats = (c) => get(`flat${c}`, () => flat(c));
  mats.glowing = (c) => get(`glow${c}`, () => flat(c, { emissive: c, emissiveIntensity: 0.55 }));
  mats.lamp = (c) => get(`lamp${c}`, () => new THREE.MeshBasicMaterial({ color: c }));
  mats.halo = () => get("halo", () => new THREE.MeshBasicMaterial({ color: 0xff8a2a, transparent: true, opacity: 0.2, depthWrite: false, blending: THREE.AdditiveBlending }));
  return mats;
}

// One mesh per material for all the gear on all the sites: far fewer draw calls than a mesh per object.
function mergeProps(root) {
  const buckets = new Map();
  root.updateMatrixWorld(true);
  root.traverse((o) => {
    if (!o.isMesh) return;
    const geo = (o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone()).applyMatrix4(o.matrixWorld);
    o.geometry.dispose();
    const b = buckets.get(o.material) || buckets.set(o.material, { list: [], shadow: o.castShadow }).get(o.material);
    b.list.push(geo);
  });
  return [...buckets].map(([material, b]) => {
    const mesh = new THREE.Mesh(mergeGeometries(b.list), material);
    b.list.forEach((g) => g.dispose());
    mesh.castShadow = b.shadow;
    return mesh;
  });
}

function skyTexture(C) {
  const cv = document.createElement("canvas"); cv.width = 2; cv.height = 256;
  const g = cv.getContext("2d"), grad = g.createLinearGradient(0, 0, 0, 256);
  const hex = (n) => `#${n.toString(16).padStart(6, "0")}`;
  grad.addColorStop(0, hex(C.zenith)); grad.addColorStop(0.55, hex(C.sky)); grad.addColorStop(1, hex(C.sky));
  g.fillStyle = grad; g.fillRect(0, 0, 2, 256);
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// ---------- view ----------
function headingToRoad(s, S) {
  let best = 1e9, angle = 0;
  S.roads.forEach((r) => {
    if (r.w < 3) return;
    for (let i = 1; i < r.p.length; i++) {
      const [ax, ay] = r.p[i - 1], [bx, by] = r.p[i], dx = bx - ax, dy = by - ay;
      const t = Math.max(0, Math.min(1, ((s.e - ax) * dx + (s.n - ay) * dy) / (dx * dx + dy * dy || 1)));
      const px = ax + t * dx - s.e, py = ay + t * dy - s.n, d = Math.hypot(px, py);
      if (d < best) { best = d; angle = Math.atan2(px, -py); }  // turn the pad's front (+z) toward the road
    }
  });
  return angle;
}

class View {
  constructor(S, opts) {
    this.S = S; this.id = opts.parkId; this.dark = opts.dark;
    const C = (this.C = THEMES[opts.dark ? "dark" : "light"]);
    const T = (this.T = terrain(S));
    this.wrap = document.createElement("div");
    this.wrap.className = "av";
    this.wrap.innerHTML = `<div class="av-tags"></div>
      <div class="av-tools glass"><button type="button" data-av="in" aria-label="Zoom in">+</button><button type="button" data-av="out" aria-label="Zoom out">−</button>
      <button type="button" data-av="left" aria-label="Rotate left">⟲</button><button type="button" data-av="right" aria-label="Rotate right">⟳</button><button type="button" data-av="reset" aria-label="Reset view">⌂</button></div>
      <div class="av-compass glass" aria-hidden="true"><span>▲<b>N</b></span></div>
      <div class="av-note"><span>Drag to rotate · right-drag to move · pinch or ⌘-scroll to zoom<br></span>Illustrative model · © OpenStreetMap contributors · elevation and imagery USGS/USDA</div>`;
    this.tags = this.wrap.querySelector(".av-tags");
    const renderer = (this.renderer = new THREE.WebGLRenderer({ antialias: true }));
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = C.exposure;
    renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap; renderer.shadowMap.autoUpdate = false;
    this.wrap.prepend(renderer.domElement);
    renderer.domElement.setAttribute("role", "img");
    renderer.domElement.setAttribute("aria-label", `${S.name} aerial model. Open sites are listed below the map.`);
    const scene = (this.scene = new THREE.Scene());
    // Parks whose sections lie kilometres apart need to be seen from farther out, with the haze pushed back.
    this.farthest = Math.max(1700, Math.hypot(T.x1 - T.x0, T.y1 - T.y0) * 1.5);
    const haze = this.farthest / 1700, fog = C.fog.map((v) => v * haze);
    scene.background = skyTexture(C); scene.fog = new THREE.Fog(C.sky, ...fog);
    scene.add(new THREE.HemisphereLight(C.hemi[0], C.hemi[1], C.hemi[2]));
    const sun = (this.sun = new THREE.DirectionalLight(C.sun, C.sunI));
    sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048); sun.shadow.bias = -0.0006; sun.shadow.normalBias = 0.6;
    scene.add(sun, sun.target);

    const [lat0, lon0] = S.origin, [kx, ky] = S.metres_per_degree;
    this.base = opts.sites.map((s) => {
      const b = { key: s.key, kind: s.kind, e: (s.lon - lon0) * kx, n: (s.lat - lat0) * ky };
      b.heading = headingToRoad(b, S);
      return b;
    });
    const rand = rng(this.id.split("@")[0]);
    scene.add(terrainMesh(T, groundTexture(S, T, C, this.base, rand)));
    const sea = water(S, T, { ...C, fog }); this.sea = sea.uniforms; scene.add(sea.mesh);
    scene.add(buildings(S, T, C, this.base.filter((s) => s.kind === "cottage"), rand));
    scene.add(vegetation(S, T, C, this.base, rand));
    scene.add(stairways(S, T, C));
    if (S.rocks.length) scene.add(boulders(S, T, C));
    this.siteGroup = new THREE.Group(); scene.add(this.siteGroup);

    this.camera = new THREE.PerspectiveCamera(34, 1.6, 2, 6000 * haze);
    // Capture-phase: plain scrolling moves the page; pinch (ctrl) or ⌘-scroll zooms the model.
    this.wrap.addEventListener("wheel", (e) => { if (!e.ctrlKey && !e.metaKey) e.stopPropagation(); }, { capture: true });
    const controls = (this.controls = new OrbitControls(this.camera, renderer.domElement));
    controls.maxPolarAngle = 1.32; controls.minDistance = 45; controls.maxDistance = this.farthest; controls.screenSpacePanning = false;
    controls.addEventListener("change", () => { this.shown = { position: this.camera.position.clone(), target: controls.target.clone() }; this.dirty = true; this.request(); });
    controls.addEventListener("start", () => (this.flight = null));  // the user takes over
    this.wrap.querySelector(".av-tools").addEventListener("click", (e) => { e.stopPropagation(); const b = e.target.closest("[data-av]"); if (b) this.tool(b.dataset.av); });

    let down = null;
    renderer.domElement.addEventListener("pointerdown", (e) => (down = [e.clientX, e.clientY]));
    renderer.domElement.addEventListener("click", (e) => {
      if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5) return;
      const r = renderer.domElement.getBoundingClientRect(), ray = new THREE.Raycaster();
      ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, 1 - ((e.clientY - r.top) / r.height) * 2), this.camera);
      const picked = ray.intersectObjects(this.siteGroup.children.filter((o) => o.userData.key), false)[0];
      if (picked) { e.stopPropagation(); this.onPick(picked.object.userData.key, e); }
    });
    this.resizer = new ResizeObserver(() => this.resize()); this.resizer.observe(this.wrap);
    this.watcher = new IntersectionObserver(([e]) => { this.offscreen = !e.isIntersecting; if (!this.offscreen) { this.dirty = true; this.request(); } });
    this.watcher.observe(this.wrap);
    this.started = performance.now();
  }

  setSites(sites, highlight) {
    const state = new Map(sites.map((s) => [s.key, s]));
    this.siteGroup.traverse((o) => { o.geometry?.dispose(); if (o.userData.own) o.material.dispose(); });
    this.siteGroup.clear(); this.flames = [];
    this.mats ||= materialCache();
    const gear = new THREE.Group();
    this.tags.innerHTML = "";
    this.items = this.base.map((b) => {
      const s = { ...b, ...state.get(b.key) };
      const y = this.T.height(s.e, s.n), holder = new THREE.Group();
      holder.position.set(s.e, y, -s.n);
      const props = siteProps(s, this.C, this.mats); props.rotation.y = s.heading; props.scale.setScalar(1.12); holder.add(props);
      gear.add(holder);
      // An unseen cylinder takes the clicks; open sites also get their glowing ring.
      const hit = new THREE.Mesh(new THREE.CylinderGeometry(4.5, 4.5, 4, 10), this.mats.hidden ||= new THREE.MeshBasicMaterial({ visible: false }));
      hit.position.set(s.e, y + 2, -s.n); hit.userData.key = s.key; this.siteGroup.add(hit);
      if (s.state !== "booked") {
        const ring = marker(s, this.C);
        ring.position.copy(holder.position); ring.traverse((o) => { if (o.isMesh) o.userData.own = true; });
        this.siteGroup.add(ring);
      }
      let tag = null;
      if (s.state !== "booked") {
        tag = document.createElement("button");
        tag.type = "button"; tag.dataset.key = s.key;
        this.tags.appendChild(tag);
      }
      return { ...s, pos: new THREE.Vector3(s.e, y + 2.5, -s.n), tag };
    });
    // Campfire flames stay separate so they can flicker.
    gear.updateMatrixWorld(true);
    const flames = [];
    gear.traverse((o) => o.userData.flame != null && flames.push(o));
    flames.forEach((o) => { this.siteGroup.attach(o); this.flames.push(o); });
    const merged = mergeProps(gear);
    if (merged.length) this.siteGroup.add(...merged);
    this.highlight = highlight; this.dirty = true;
    this.renderer.shadowMap.needsUpdate = true;
    this.request();
  }

  setHighlight(key) { this.highlight = key; this.dirty = true; this.request(); }

  // Frame the chosen section (or the whole park) from over the water.
  focus(section, facing) {
    if (this.S.water) facing = 180;  // no ocean to look in from: view from the south
    const list = this.items.filter((s) => section === "all" || String(s.facility_id) === String(section));
    const pts = (list.length ? list : this.items).map((s) => s.pos);
    if (!pts.length) pts.push(new THREE.Vector3(0, this.T.height(0, 0), 0));
    const box = new THREE.Box3().setFromPoints(pts), target = box.getCenter(new THREE.Vector3());
    const f = (facing * Math.PI) / 180;
    // In hilly parks, look down more steeply until the ground in front no longer hides the sites.
    let pitch = PITCH;
    const hidden = (a) => pts.filter((_, i) => i % Math.ceil(pts.length / 24) === 0).filter((p) => {
      for (let d = 15; d < 600; d += 12) {
        const x = p.x + Math.sin(f) * d, y = -p.z + Math.cos(f) * d;
        if (this.T.height(x, y) > p.y + d * Math.tan(a) + 3) return true;
      }
      return false;
    }).length;
    while (pitch < 1.15 && hidden(pitch) > 3) pitch += 0.08;
    const dir = new THREE.Vector3(Math.sin(f) * Math.cos(pitch), Math.sin(pitch), -Math.cos(f) * Math.cos(pitch));
    let dist = 90;
    for (; dist < this.farthest - 200; dist *= 1.06) {
      this.camera.position.copy(target).addScaledVector(dir, dist); this.camera.lookAt(target); this.camera.updateMatrixWorld();
      if (pts.every((p) => { const v = p.clone().project(this.camera); return Math.abs(v.x) < 0.92 && v.y < 0.55 && v.y > -0.75; })) break;
    }
    this.home = { position: this.camera.position.clone(), target: target.clone() };
    // Glide in: from where the camera was, or from higher and farther out on the first look.
    const from = this.shown ? { position: this.shown.position, target: this.shown.target }
      : { position: target.clone().addScaledVector(dir, dist * 1.9).add(new THREE.Vector3(0, dist * 0.5, 0)), target: target.clone() };
    this.glide(from, this.home);
    const reach = Math.min(480, Math.max(130, box.getSize(new THREE.Vector3()).length() * 0.75));
    const s = this.sun;
    s.target.position.copy(target); s.position.copy(target).addScaledVector(new THREE.Vector3(...this.C.sunDir).normalize(), 700);
    Object.assign(s.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach, near: 100, far: 1400 });
    s.shadow.camera.updateProjectionMatrix();
    this.renderer.shadowMap.needsUpdate = true;
    this.dirty = true; this.request();
  }

  glide(from, to, ms = 1300) {
    const end = { position: to.position.clone(), target: to.target.clone() };
    const start = { position: from.position.clone(), target: from.target.clone() };
    const place = (t) => {
      this.camera.position.lerpVectors(start.position, end.position, t);
      this.controls.target.lerpVectors(start.target, end.target, t);
      this.controls.update();
      this.shown = { position: this.camera.position.clone(), target: this.controls.target.clone() };
    };
    this.flight = null;
    if (reduceMotion.matches) return place(1);
    place(0);
    this.flight = { began: null, step: (now) => {
      this.flight.began ??= now;
      const t = Math.min(1, (now - this.flight.began) / ms);
      place(1 - Math.pow(1 - t, 3));
      if (t === 1) this.flight = null;
    } };
    this.request();
  }

  tool(what) {
    const t = this.controls.target, off = this.camera.position.clone().sub(t);
    this.flight = null;
    if (what === "reset") return this.glide({ position: this.camera.position, target: t }, this.home, 800);
    else {
      if (what === "in" || what === "out") off.setLength(Math.max(45, Math.min(this.farthest, off.length() * (what === "in" ? 0.75 : 1.33))));
      else off.applyAxisAngle(new THREE.Vector3(0, 1, 0), (what === "left" ? -1 : 1) * Math.PI / 8);
      this.camera.position.copy(t).add(off);
    }
    this.controls.update(); this.dirty = true; this.request();
  }

  resize() {
    const w = this.wrap.clientWidth, h = this.wrap.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
    if (this.pending) { const p = this.pending; this.pending = null; this.focus(...p); }
    this.dirty = true; this.request();
  }

  // Callouts: a card on a leader line where there is room, otherwise a small numbered pin.
  layout() {
    const w = this.wrap.clientWidth, h = this.wrap.clientHeight, used = [];
    const shown = this.items.filter((s) => s.tag).map((s) => ({ s, v: s.pos.clone().project(this.camera) }));
    const rank = (a) => (a.s.key === this.highlight ? 0 : a.s.state === "open" ? (a.s.premium ? 1 : 2) : 3);
    shown.sort((a, b) => rank(a) - rank(b) || a.v.y - b.v.y);
    const free = (r) => r[0] > 4 && r[1] > 4 && r[2] < w - 4 && r[3] < h - 4 && !used.some((u) => r[0] < u[2] && r[2] > u[0] && r[1] < u[3] && r[3] > u[1]);
    // With only a few open sites each gets a card; in a crowd they are pins, and the chosen one gets the card.
    const onScreen = shown.filter(({ v }) => v.z < 1 && Math.abs(v.x) < 1 && Math.abs(v.y) < 1).length;
    shown.forEach(({ s, v }) => {
      const x = ((v.x + 1) / 2) * w, y = ((1 - v.y) / 2) * h, t = s.tag;
      if (v.z > 1 || x < 0 || x > w || y < 0 || y > h) { t.hidden = true; return; }
      t.hidden = false;
      const cw = 108, ch = 40;
      const wanted = onScreen <= 10 || s.key === this.highlight;
      // The leader line claims space too, so one card's line never crosses another card.
      const lift = wanted ? [34, 78, 122].find((l) => free([x - cw / 2, y - l - ch, x + cw / 2, y - l]) && free([x - 4, y - l, x + 4, y - 4])) : undefined;
      const hl = s.key === this.highlight ? " hl" : "";
      const label = `${s.number} ${s.typeLabel}: ${s.state === "open" ? "open all nights" : "open some nights"}${s.premium ? ", premium" : ""}`;
      t.setAttribute("aria-label", label); t.title = label;
      if (lift) {
        used.push([x - cw / 2, y - lift - ch, x + cw / 2, y - lift], [x - 4, y - lift, x + 4, y]);
        t.className = `av-card ${s.state}${s.premium ? " prem" : ""}${hl}`;
        t.style.setProperty("--lift", `${lift}px`);
        t.innerHTML = `<span class="av-box"><b>${s.badges}${s.numberHtml}</b><small>${s.caption}</small></span><i></i>`;
      } else {
        t.className = `av-pin ${s.state}${hl}`;
        t.innerHTML = s.numberHtml;
        used.push([x - 12, y - 9, x + 12, y + 9]);
      }
      t.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
    });
    const f = this.camera.getWorldDirection(new THREE.Vector3());
    this.wrap.querySelector(".av-compass span").style.transform = `rotate(${-Math.atan2(f.x, -f.z)}rad)`;
  }

  frame(now) {
    this.raf = 0;
    if (!this.wrap.isConnected || !this.wrap.offsetParent || this.offscreen) return;  // hidden: stop until the next request
    const moving = !reduceMotion.matches;
    if (moving && !this.dirty && now - this.last < 32) return this.request();
    this.last = now;
    this.flight?.step(now);
    const t = moving ? (now - this.started) / 1000 : 0;
    this.sea.time.value = t;
    (this.flames || []).forEach((f) => f.scale.set(1, 0.8 + 0.35 * Math.abs(Math.sin(t * 7 + f.userData.flame)), 1));
    if (this.dirty) { this.camera.updateMatrixWorld(); this.layout(); this.dirty = false; }
    this.renderer.render(this.scene, this.camera);
    if (moving) this.request();
  }

  request() { if (!this.raf) this.raf = requestAnimationFrame((n) => this.frame(n)); }

  dispose() {
    cancelAnimationFrame(this.raf); this.resizer.disconnect(); this.watcher.disconnect(); this.controls.dispose();
    this.scene.traverse((o) => { o.geometry?.dispose(); [].concat(o.material || []).forEach((m) => { m.map?.dispose(); m.uniforms?.shore?.value.dispose(); m.dispose(); }); });
    this.renderer.dispose(); this.renderer.forceContextLoss(); this.wrap.remove();
  }
}

/* opts: {parkId, dark, facing, section, highlight, sites: [...], onPick(key, event), isCurrent()} */
export async function mount(stage, opts) {
  const S = await loadScene(opts.parkId);
  if (!opts.isCurrent()) return;
  const same = view && view.id === opts.parkId && view.dark === opts.dark && view.base.length === opts.sites.length;
  let camera = null;
  if (!same) {
    if (view && view.id === opts.parkId && view.section === opts.section) camera = [view.camera.position.clone(), view.controls.target.clone()];  // theme change
    view?.dispose(); view = null;
    view = new View(S, opts);
  }
  view.onPick = opts.onPick;
  stage.replaceChildren(view.wrap);
  view.resize();
  view.setSites(opts.sites, opts.highlight);
  if (!same || view.section !== opts.section) {
    view.section = opts.section;
    view.focus(opts.section, opts.facing);
    if (camera) { view.flight = null; view.camera.position.copy(camera[0]); view.controls.target.copy(camera[1]); view.controls.update(); }
  }
}

export function highlight(key) { view?.setHighlight(key); }
