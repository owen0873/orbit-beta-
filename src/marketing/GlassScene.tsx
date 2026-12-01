/**
 * The four glass 3D models: twisted chrome ring, glass pie, glass lenses and a faceted crystal.
 * Plain three.js, loaded lazily so signed-in users never download it. No external images: each model gets
 * its own colourful reflection map painted on a canvas, which is where most of the look comes from.
 */
import { useEffect, useRef } from "react";
import * as THREE from "three";

export type SceneKind = "ring" | "pie" | "discs" | "crystal";

type Rgb = [number, number, number];
type Blob = { x: number; y: number; rx: number; ry: number; c: Rgb; a?: number };
type Sky = { stops: [number, string][]; blobs: Blob[] };

/** Paints a sky (gradient + soft coloured light blobs) on a canvas and turns it into a reflection map. */
function makeEnvironment(renderer: THREE.WebGLRenderer, sky: Sky) {
  const W = 1024, H = 512;
  const cv = document.createElement("canvas"); cv.width = W; cv.height = H;
  const g = cv.getContext("2d")!;
  const lg = g.createLinearGradient(0, 0, 0, H);
  sky.stops.forEach(([p, c]) => lg.addColorStop(p, c));
  g.fillStyle = lg; g.fillRect(0, 0, W, H);
  for (const b of sky.blobs) {
    for (const dx of [-1, 0, 1]) { // wrap around the seam
      g.save(); g.translate((b.x + dx) * W, b.y * H); g.scale(b.rx * W, b.ry * H);
      const rg = g.createRadialGradient(0, 0, 0, 0, 0, 1); const a = b.a ?? 1; const [r, gg, bb] = b.c;
      rg.addColorStop(0, `rgba(${r},${gg},${bb},${a})`); rg.addColorStop(0.5, `rgba(${r},${gg},${bb},${a * 0.5})`); rg.addColorStop(1, `rgba(${r},${gg},${bb},0)`);
      g.fillStyle = rg; g.fillRect(-1, -1, 2, 2); g.restore();
    }
  }
  const tex = new THREE.CanvasTexture(cv); tex.mapping = THREE.EquirectangularReflectionMapping; tex.colorSpace = THREE.SRGBColorSpace;
  const pm = new THREE.PMREMGenerator(renderer); const env = pm.fromEquirectangular(tex).texture; pm.dispose(); tex.dispose();
  return env;
}

const SKY: Record<SceneKind, Sky> = {
  ring: {
    stops: [[0, "#3a18d0"], [0.45, "#1a1280"], [1, "#0a0540"]],
    blobs: [
      { x: 0.12, y: 0.35, rx: 0.16, ry: 0.28, c: [255, 70, 225] }, { x: 0.3, y: 0.28, rx: 0.07, ry: 0.1, c: [255, 215, 255] },
      { x: 0.5, y: 0.5, rx: 0.22, ry: 0.3, c: [25, 60, 255] }, { x: 0.66, y: 0.55, rx: 0.07, ry: 0.07, c: [70, 245, 255] },
      { x: 0.82, y: 0.3, rx: 0.18, ry: 0.3, c: [140, 60, 255] }, { x: 0.45, y: 0.82, rx: 0.2, ry: 0.15, c: [255, 105, 235] },
      { x: 0.93, y: 0.6, rx: 0.07, ry: 0.08, c: [70, 245, 255] }, { x: 0.38, y: 0.6, rx: 0.1, ry: 0.05, c: [255, 255, 255], a: 0.9 }, { x: 0.6, y: 0.2, rx: 0.2, ry: 0.1, c: [255, 170, 255] }, { x: 0.2, y: 0.75, rx: 0.15, ry: 0.1, c: [255, 190, 250] }, { x: 0.78, y: 0.85, rx: 0.12, ry: 0.1, c: [255, 220, 255] },
    ],
  },
  pie: {
    stops: [[0, "#050c30"], [0.3, "#0d1c6a"], [0.47, "#1a2f95"], [0.5, "#f4e6ff"], [0.65, "#cfb3ff"], [0.85, "#ffc9f2"], [1, "#b8a0ff"]],
    blobs: [
      { x: 0.08, y: 0.62, rx: 0.1, ry: 0.14, c: [255, 120, 220] }, { x: 0.22, y: 0.6, rx: 0.08, ry: 0.14, c: [90, 240, 255] },
      { x: 0.36, y: 0.64, rx: 0.1, ry: 0.14, c: [255, 240, 140] }, { x: 0.5, y: 0.62, rx: 0.08, ry: 0.14, c: [255, 255, 255] },
      { x: 0.64, y: 0.64, rx: 0.1, ry: 0.14, c: [210, 140, 255] }, { x: 0.78, y: 0.6, rx: 0.08, ry: 0.14, c: [110, 255, 235] },
      { x: 0.92, y: 0.64, rx: 0.1, ry: 0.14, c: [255, 150, 230] }, { x: 0.3, y: 0.82, rx: 0.14, ry: 0.1, c: [120, 170, 255] },
      { x: 0.7, y: 0.85, rx: 0.14, ry: 0.1, c: [255, 190, 240] }, { x: 0.45, y: 0.2, rx: 0.2, ry: 0.1, c: [60, 110, 230], a: 0.7 },
    ],
  },
  discs: {
    stops: [[0, "#ffe9ff"], [0.3, "#c36bff"], [0.55, "#6a22ff"], [0.8, "#e04cf0"], [1, "#4a1aa8"]],
    blobs: [
      { x: 0.1, y: 0.3, rx: 0.14, ry: 0.16, c: [255, 130, 245] }, { x: 0.35, y: 0.5, rx: 0.16, ry: 0.2, c: [50, 40, 255] },
      { x: 0.6, y: 0.7, rx: 0.14, ry: 0.14, c: [255, 90, 235] }, { x: 0.8, y: 0.4, rx: 0.14, ry: 0.18, c: [90, 90, 255] },
      { x: 0.5, y: 0.1, rx: 0.2, ry: 0.08, c: [255, 245, 255] }, { x: 0.95, y: 0.75, rx: 0.1, ry: 0.1, c: [120, 235, 255] },
      { x: 0.25, y: 0.85, rx: 0.12, ry: 0.1, c: [255, 160, 250] }, { x: 0.7, y: 0.25, rx: 0.1, ry: 0.1, c: [255, 255, 255] },
    ],
  },
  crystal: {
    stops: [[0, "#fbeeff"], [0.25, "#c25bff"], [0.5, "#2418b0"], [0.75, "#6a2ad8"], [1, "#080340"]],
    blobs: [
      { x: 0.08, y: 0.4, rx: 0.1, ry: 0.3, c: [255, 255, 255] }, { x: 0.28, y: 0.28, rx: 0.12, ry: 0.16, c: [255, 80, 235] },
      { x: 0.5, y: 0.55, rx: 0.18, ry: 0.25, c: [10, 10, 130] }, { x: 0.68, y: 0.5, rx: 0.08, ry: 0.12, c: [60, 230, 255] },
      { x: 0.86, y: 0.35, rx: 0.14, ry: 0.2, c: [60, 90, 255] }, { x: 0.7, y: 0.82, rx: 0.14, ry: 0.12, c: [255, 130, 245] },
      { x: 0.4, y: 0.85, rx: 0.1, ry: 0.1, c: [100, 240, 255] },
    ],
  },
};

/* ------------------------------------------------------------------ ring */
/** A rope-like ring: the tube has spiral ridges, so spinning it makes the ridges flow around the ring. */
function ringGeometry(R = 1.5, a0 = 0.72, b0 = 0.5, around = 360, tube = 108, lobes = 6, twists = 11, depth = 0.17) {
  const pos: number[] = []; const idx: number[] = [];
  for (let i = 0; i < around; i++) {
    const u = (i / around) * Math.PI * 2;
    for (let j = 0; j < tube; j++) {
      const v = (j / tube) * Math.PI * 2;
      const c = Math.cos(lobes * v + twists * u);
      const ridge = 1 + depth * (0.75 * c + 0.25 * Math.cos(2 * (lobes * v + twists * u)));
      const rad = R + a0 * ridge * Math.cos(v);
      pos.push(rad * Math.cos(u), b0 * ridge * Math.sin(v), rad * Math.sin(u));
    }
  }
  for (let i = 0; i < around; i++) for (let j = 0; j < tube; j++) {
    const a = i * tube + j, b = ((i + 1) % around) * tube + j, c = ((i + 1) % around) * tube + ((j + 1) % tube), d = i * tube + ((j + 1) % tube);
    idx.push(a, b, d, b, c, d);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals();
  return g;
}

function buildRing() {
  const group = new THREE.Group();
  const geo = ringGeometry();
  const mat = new THREE.MeshPhysicalMaterial({
    color: 0xffffff, metalness: 1, roughness: 0.17, envMapIntensity: 1.9,
    iridescence: 0.55, iridescenceIOR: 1.35, iridescenceThicknessRange: [120, 520], clearcoat: 0.4, clearcoatRoughness: 0.08,
  });
  const mesh = new THREE.Mesh(geo, mat); group.add(mesh);
  group.rotation.set(0.95, 0, 0.5);
  return {
    group, dispose: () => { geo.dispose(); mat.dispose(); },
    update: (t: number, px: number, py: number) => {
      mesh.rotation.y = t * 0.5;                                       // the spin
      group.rotation.x = 0.95 + Math.sin(t * 0.35) * 0.08 + py * 0.15;
      group.rotation.z = 0.5 + Math.cos(t * 0.3) * 0.05 + px * 0.12;
    },
  };
}

/* ------------------------------------------------------------------- pie */
/** Colours the pie by hand: tops fade from deep blue to azure with a pink-violet edge, walls run through pastel rainbow streaks. */
function paintPie(g: THREE.BufferGeometry, R: number, depth: number) {
  g.computeVertexNormals();
  const pos = g.getAttribute("position"), nor = g.getAttribute("normal"); const col: number[] = [];
  const pastel = [0xffc4f2, 0xb6f3ff, 0xd3bcff, 0xfff0c4, 0xffffff, 0xc4ffe9].map((h) => new THREE.Color(h));
  const deep = new THREE.Color(0x0c2a80), azure = new THREE.Color(0x2a74d6), edge = new THREE.Color(0xd77cf0), c = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i), r = Math.hypot(x, z) / R;
    if (Math.abs(nor.getY(i)) > 0.75) {
      // cap triangles only have vertices at the centre and on the arc, so the gradient runs between those two
      const t = Math.min(1, Math.max(0, r / 0.95));
      c.copy(deep).lerp(azure, t * 0.9).lerp(edge, t * t * 0.22);
    } else {
      const k = ((Math.atan2(z, x) / (Math.PI * 2) + 1) * 6 + (y / depth) * 0.6) % pastel.length;
      const i0 = Math.floor(k), f = k - i0; c.copy(pastel[i0 % pastel.length]).lerp(pastel[(i0 + 1) % pastel.length], f);
    }
    col.push(c.r, c.g, c.b);
  }
  g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
}

function buildPie() {
  const group = new THREE.Group();
  const values = [0.29, 0.24, 0.2, 0.16, 0.11];
  const R = 1.75, depth = 0.6, gap = 0.04;
  const mats: THREE.Material[] = []; const geos: THREE.BufferGeometry[] = [];
  const slices: { mesh: THREE.Mesh; dir: THREE.Vector3; phase: number; amp: number }[] = [];
  const cap = new THREE.MeshPhysicalMaterial({
    color: 0xffffff, vertexColors: true, metalness: 0, roughness: 0.2, clearcoat: 0.4, clearcoatRoughness: 0.1, envMapIntensity: 0.25,
    iridescence: 0,
  });
  const side = new THREE.MeshPhysicalMaterial({
    color: 0xffffff, vertexColors: true, metalness: 0.0, roughness: 0.1, clearcoat: 1, clearcoatRoughness: 0.03, envMapIntensity: 1.8,
    iridescence: 1, iridescenceIOR: 2.0, iridescenceThicknessRange: [300, 1500],
  });
  mats.push(cap, side);
  let a0 = Math.PI * 0.02;
  values.forEach((v, i) => {
    const a1 = a0 + v * Math.PI * 2;
    const s = new THREE.Shape(); s.moveTo(0, 0); s.absarc(0, 0, R, a0 + gap, a1 - gap, false); s.lineTo(0, 0);
    const g = new THREE.ExtrudeGeometry(s, { depth, bevelEnabled: true, bevelSize: 0.06, bevelThickness: 0.07, bevelSegments: 5, curveSegments: 40 });
    g.rotateX(-Math.PI / 2); geos.push(g); paintPie(g, R, depth);
    const mesh = new THREE.Mesh(g, [cap, side]);
    const mid = (a0 + a1) / 2;
    group.add(mesh);
    slices.push({ mesh, dir: new THREE.Vector3(Math.cos(mid), 0, -Math.sin(mid)), phase: i * 1.35, amp: 0.28 + (i % 3) * 0.08 });
    a0 = a1;
  });
  group.rotation.set(0.85, 0, 0.1);
  return {
    group, dispose: () => { geos.forEach((g) => g.dispose()); mats.forEach((m) => m.dispose()); },
    update: (t: number, px: number, py: number) => {
      slices.forEach((s) => {
        const h = Math.sin(t * 1.05 + s.phase) * s.amp;                    // the slices rise and fall
        const out = 0.04 + Math.max(0, h) * 0.18;
        s.mesh.position.set(s.dir.x * out, h, s.dir.z * out);
      });
      group.rotation.y = -0.45 + Math.sin(t * 0.3) * 0.3 + px * 0.2;
      group.rotation.x = 0.85 + py * 0.12;
    },
  };
}

/* ----------------------------------------------------------------- discs */
/** A glass dish: thick rounded rim, shallow hollow in the middle. */
function dishGeometry() {
  const prof: [number, number][] = [
    [0, -0.1], [0.55, -0.1], [0.9, -0.095], [0.975, -0.07], [1, -0.02], [0.995, 0.04], [0.965, 0.085], [0.915, 0.1], [0.86, 0.095], // outer wall and rim
    [0.78, 0.06], [0.62, 0.0], [0.4, -0.04], [0.2, -0.06], [0, -0.065],                                                            // hollow
  ];
  const g = new THREE.LatheGeometry(prof.map(([x, y]) => new THREE.Vector2(x, y)), 112);
  const col: number[] = []; const rim = new THREE.Color(0xfff0ff), body = new THREE.Color(0xb07aff), inner = new THREE.Color(0x8a3dff);
  const n = prof.length;
  for (let i = 0; i < g.getAttribute("position").count; i++) {
    const j = i % n; const c = j <= 2 ? body : j <= 9 ? rim : inner;
    col.push(c.r, c.g, c.b);
  }
  g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  return g;
}

function buildDiscs() {
  const group = new THREE.Group();
  const centres: [number, number][] = [[260, 275], [300, 420], [340, 540], [400, 650], [480, 775], [585, 880], [720, 965], [887, 1022]];
  const widths = [335, 310, 285, 255, 230, 200, 175, 150];
  const geo = dishGeometry();
  const mat = new THREE.MeshPhysicalMaterial({
    color: 0xffffff, vertexColors: true, metalness: 0.35, roughness: 0.1, envMapIntensity: 2.0,
    iridescence: 0.9, iridescenceIOR: 1.5, iridescenceThicknessRange: [150, 700], clearcoat: 1, clearcoatRoughness: 0.05,
  });
  const items: { m: THREE.Mesh; base: THREE.Vector3 }[] = [];
  centres.forEach(([x, y], i) => {
    const r = widths[i] / 2 / 285;
    const m = new THREE.Mesh(geo, mat); m.scale.setScalar(r);
    const base = new THREE.Vector3((x - 520) / 285, -(y - 610) / 285, i * 0.2);
    m.position.copy(base); group.add(m); items.push({ m, base });
  });
  return {
    group, dispose: () => { geo.dispose(); mat.dispose(); },
    update: (t: number, px: number, py: number) => {
      items.forEach(({ m, base }, i) => {
        const w = t * 1.5 - i * 0.55;                                       // a wave runs down the line
        m.rotation.x = 0.85 + Math.sin(w) * 0.18 + py * 0.12;                // tip
        m.rotation.z = -0.22 + Math.cos(w * 0.7) * 0.12 + px * 0.1;         // lean
        m.position.y = base.y + Math.sin(w) * 0.1;                          // lift
        m.position.x = base.x + Math.cos(w * 0.8) * 0.05;
      });
      group.rotation.z = Math.sin(t * 0.4) * 0.03;
    },
  };
}

/* --------------------------------------------------------------- crystal */
/** A frosted, faceted crystal: every face is a thin glass prism, so edges are bevelled and you see through to the far side. */
function buildCrystal() {
  const group = new THREE.Group(); const geos: THREE.BufferGeometry[] = []; const mats: THREE.Material[] = [];
  const tints = [0xff8cf2, 0x9fb0ff, 0xffffff, 0xd7a3ff, 0x8fdcff, 0xffb8f0];
  const glow = [0x050a40, 0x9a1f90, 0x050a40, 0x9a88c8, 0x1830b8, 0x050a40, 0x5a24c8, 0x1830b8, 0x9a88c8, 0x1a90b0];
  const base = new THREE.IcosahedronGeometry(1.8, 0).toNonIndexed();
  const pos = base.getAttribute("position"); const faces: { m: THREE.Mesh; n: THREE.Vector3; phase: number }[] = [];
  for (let f = 0; f < pos.count / 3; f++) {
    const a = new THREE.Vector3().fromBufferAttribute(pos, f * 3), b = new THREE.Vector3().fromBufferAttribute(pos, f * 3 + 1), c = new THREE.Vector3().fromBufferAttribute(pos, f * 3 + 2);
    const centre = a.clone().add(b).add(c).divideScalar(3), n = centre.clone().normalize();
    const e1 = b.clone().sub(a).normalize(), e2 = n.clone().cross(e1).normalize();
    const to2 = (v: THREE.Vector3) => new THREE.Vector2(v.clone().sub(centre).dot(e1), v.clone().sub(centre).dot(e2));
    const pa = to2(a), pb = to2(b), pc = to2(c); const sh = new THREE.Shape(); sh.moveTo(pa.x, pa.y); sh.lineTo(pb.x, pb.y); sh.lineTo(pc.x, pc.y); sh.closePath();
    const g = new THREE.ExtrudeGeometry(sh, { depth: 0.5, bevelEnabled: true, bevelSize: 0.08, bevelThickness: 0.09, bevelSegments: 4 }); geos.push(g);
    const tint = new THREE.Color(tints[(f * 7) % tints.length]);
    const mat = new THREE.MeshPhysicalMaterial({
      color: 0x9a80ff, metalness: 0, roughness: 0.2, transmission: 1, thickness: 1.4, ior: 1.45, side: THREE.DoubleSide,
      specularColor: tint, specularIntensity: 1, sheen: 1, sheenColor: tint, sheenRoughness: 0.4,
      iridescence: 1, iridescenceIOR: 1.5, iridescenceThicknessRange: [200, 800], clearcoat: 1, clearcoatRoughness: 0.12, envMapIntensity: 1.7,
      emissive: new THREE.Color(glow[(f * 5) % glow.length]), emissiveIntensity: 1,
    }); mats.push(mat);
    const mesh = new THREE.Mesh(g, mat);
    mesh.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(e1, e2, n));
    mesh.position.copy(centre).addScaledVector(n, -0.55);
    group.add(mesh); faces.push({ m: mesh, n, phase: f * 0.7 });
  }
  base.dispose();
  const home = faces.map((f) => f.m.position.clone());
  return {
    group, dispose: () => { geos.forEach((g) => g.dispose()); mats.forEach((m) => m.dispose()); },
    update: (t: number, px: number, py: number) => {
      const burst = Math.pow(Math.max(0, Math.sin(t * 0.7)), 3);         // brief: faces drift apart, then close up again
      faces.forEach((f, i) => { f.m.position.copy(home[i]).addScaledVector(f.n, burst * (0.16 + 0.06 * Math.sin(f.phase + t))); });
      group.rotation.y = t * 0.4 + px * 0.3; group.rotation.x = 0.4 + Math.sin(t * 0.5) * 0.15 + py * 0.2; group.rotation.z = 0.1 + Math.sin(t * 0.3) * 0.1;
      group.position.y = Math.sin(t * 0.9) * 0.1;
    },
  };
}

/* ------------------------------------------------------------- component */
const LIGHTS: Record<SceneKind, { ambient: [number, number]; key: [number, number, [number, number, number]] }> = {
  ring: { ambient: [0xffffff, 0], key: [0xffffff, 0, [0, 0, 1]] },
  pie: { ambient: [0xffffff, 0.6], key: [0xfff0ff, 0.9, [-3, 5, 4]] },
  discs: { ambient: [0xffe8ff, 0.5], key: [0xffe6ff, 0.9, [-3, 4, 5]] },
  crystal: { ambient: [0xffe8ff, 0.1], key: [0xffffff, 0.4, [-4, 3, 5]] },
};
const CAMERA_Z: Record<SceneKind, number> = { ring: 7.6, pie: 7.8, discs: 7.8, crystal: 8.4 };

export default function GlassScene({ kind, className }: { kind: SceneKind; className?: string }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = host.current; if (!el) return;
    let renderer: THREE.WebGLRenderer;
    try { renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" }); } catch { return; }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    renderer.toneMapping = kind === "pie" ? THREE.NeutralToneMapping : THREE.ACESFilmicToneMapping; // ACES drags saturated blues towards purple
    renderer.toneMappingExposure = kind === "pie" ? 1.0 : 1.1;
    (renderer as unknown as { transmissionResolutionScale: number }).transmissionResolutionScale = 0.5;
    renderer.domElement.style.cssText = "width:100%;height:100%;display:block";
    el.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.environment = makeEnvironment(renderer, SKY[kind]);
    const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 60); camera.position.set(0, 0, CAMERA_Z[kind]);
    const obj = kind === "ring" ? buildRing() : kind === "pie" ? buildPie() : kind === "discs" ? buildDiscs() : buildCrystal();
    scene.add(obj.group);
    const L = LIGHTS[kind];
    scene.add(new THREE.AmbientLight(L.ambient[0], L.ambient[1]));
    const key = new THREE.DirectionalLight(L.key[0], L.key[1]); key.position.set(...L.key[2]); scene.add(key);

    const resize = () => { const w = el.clientWidth || 1, h = el.clientHeight || 1; renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix(); };
    const ro = new ResizeObserver(resize); ro.observe(el); resize();

    let px = 0, py = 0, tx = 0, ty = 0;
    const onMove = (e: PointerEvent) => { tx = (e.clientX / window.innerWidth - 0.5) * 2; ty = (e.clientY / window.innerHeight - 0.5) * 2; };
    window.addEventListener("pointermove", onMove, { passive: true });

    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const clock = new THREE.Clock(); let t = 0.6, raf = 0, visible = true, acc = 0, n = 0, ratio = renderer.getPixelRatio();
    const frame = () => {
      raf = 0; if (!visible || document.hidden) return;
      const dt = clock.getDelta(); t += Math.min(dt, 0.05);
      acc += dt; n++;
      if (n === 40) { // too slow? render at lower resolution (same look, fewer pixels)
        if (acc / n > 0.026 && ratio > 0.75) { ratio = Math.max(0.75, ratio - 0.25); renderer.setPixelRatio(ratio); resize(); }
        acc = 0; n = 0;
      }
      px += (tx - px) * 0.05; py += (ty - py) * 0.05;
      scene.environmentRotation.y = t * 0.12;                              // reflections drift slowly, so the glass shimmers
      obj.update(t, px, py); renderer.render(scene, camera);
      if (!reduce) raf = requestAnimationFrame(frame);
    };
    const start = () => { if (!raf) { clock.getDelta(); raf = requestAnimationFrame(frame); } };
    const io = new IntersectionObserver(([e]) => { visible = e.isIntersecting; if (visible) start(); }, { threshold: 0.01 }); io.observe(el);
    const onVis = () => { if (!document.hidden) start(); };
    document.addEventListener("visibilitychange", onVis);
    start();

    return () => {
      cancelAnimationFrame(raf); io.disconnect(); ro.disconnect();
      window.removeEventListener("pointermove", onMove); document.removeEventListener("visibilitychange", onVis);
      obj.dispose(); (scene.environment as THREE.Texture | null)?.dispose(); renderer.dispose(); renderer.domElement.remove();
    };
  }, [kind]);
  return <div ref={host} className={className} aria-hidden="true" />;
}
