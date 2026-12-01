/**
 * The four glass 3D models: twisted chrome ring, glass pie, glass lenses and a chrome knot.
 * Plain three.js, loaded lazily so signed-in users never download it. No external images: each model gets
 * its own colourful reflection map painted on a canvas, which is where most of the look comes from.
 */
import { useEffect, useRef } from "react";
import * as THREE from "three";

export type SceneKind = "ring" | "pie" | "discs" | "knot";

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
  knot: { stops: [[0, "#3a18d0"], [0.45, "#1a1280"], [1, "#0a0540"]], blobs: [] },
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

/* ------------------------------------------------------------------ knot */
/** A twisted chrome rope tied in a trefoil knot: same finish as the ring, smaller and denser. */
function knotGeometry(segs = 420, tube = 84, r = 0.36, lobes = 5, twists = 9, depth = 0.16) {
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i < 240; i++) {
    const u = (i / 240) * Math.PI * 2;
    pts.push(new THREE.Vector3(Math.sin(u) + 2 * Math.sin(2 * u), Math.cos(u) - 2 * Math.cos(2 * u), -Math.sin(3 * u)).multiplyScalar(0.62));
  }
  const curve = new THREE.CatmullRomCurve3(pts, true, "centripetal"); const frames = curve.computeFrenetFrames(segs, true);
  const pos: number[] = []; const idx: number[] = []; const P = new THREE.Vector3();
  for (let i = 0; i < segs; i++) {
    curve.getPointAt(i / segs, P); const N = frames.normals[i], B = frames.binormals[i];
    for (let j = 0; j < tube; j++) {
      const v = (j / tube) * Math.PI * 2;
      const ph = lobes * v + twists * (i / segs) * Math.PI * 2;
      const ridge = 1 + depth * (0.75 * Math.cos(ph) + 0.25 * Math.cos(2 * ph));
      const k = r * ridge;
      pos.push(P.x + (N.x * Math.cos(v) + B.x * Math.sin(v)) * k, P.y + (N.y * Math.cos(v) + B.y * Math.sin(v)) * k, P.z + (N.z * Math.cos(v) + B.z * Math.sin(v)) * k);
    }
  }
  for (let i = 0; i < segs; i++) for (let j = 0; j < tube; j++) {
    const a = i * tube + j, b = ((i + 1) % segs) * tube + j, c = ((i + 1) % segs) * tube + ((j + 1) % tube), d = i * tube + ((j + 1) % tube);
    idx.push(a, b, d, b, c, d);
  }
  const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals();
  return g;
}

function buildKnot() {
  const group = new THREE.Group(); const geo = knotGeometry();
  const mat = new THREE.MeshPhysicalMaterial({
    color: 0xffffff, metalness: 1, roughness: 0.15, envMapIntensity: 1.9,
    iridescence: 0.55, iridescenceIOR: 1.35, iridescenceThicknessRange: [120, 520], clearcoat: 0.4, clearcoatRoughness: 0.08,
  });
  group.add(new THREE.Mesh(geo, mat));
  return {
    group, dispose: () => { geo.dispose(); mat.dispose(); },
    update: (t: number, px: number, py: number) => {
      group.rotation.y = t * 0.55 + px * 0.3; group.rotation.x = 0.5 + Math.sin(t * 0.6) * 0.25 + py * 0.25; group.rotation.z = Math.sin(t * 0.4) * 0.2;
      group.position.y = Math.sin(t * 1.1) * 0.08;
    },
  };
}

/* ------------------------------------------------------------- component */
const LIGHTS: Record<SceneKind, { ambient: [number, number]; key: [number, number, [number, number, number]] }> = {
  ring: { ambient: [0xffffff, 0], key: [0xffffff, 0, [0, 0, 1]] },
  pie: { ambient: [0xffffff, 0.6], key: [0xfff0ff, 0.9, [-3, 5, 4]] },
  discs: { ambient: [0xffe8ff, 0.5], key: [0xffe6ff, 0.9, [-3, 4, 5]] },
  knot: { ambient: [0xffffff, 0], key: [0xffffff, 0, [0, 0, 1]] },
};
const CAMERA_Z: Record<SceneKind, number> = { ring: 7.6, pie: 7.8, discs: 7.8, knot: 7.4 };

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
    scene.environment = makeEnvironment(renderer, SKY[kind === "knot" ? "ring" : kind]);
    const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 60); camera.position.set(0, 0, CAMERA_Z[kind]);
    const obj = kind === "ring" ? buildRing() : kind === "pie" ? buildPie() : kind === "discs" ? buildDiscs() : buildKnot();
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
      obj.dispose(); (scene.environment as THREE.Texture | null)?.dispose(); renderer.dispose(); renderer.forceContextLoss(); renderer.domElement.remove();
    };
  }, [kind]);
  return <div ref={host} className={className} aria-hidden="true" />;
}
