/**
 * The three glass 3D models: twisted chrome ring, glass pie and a chrome knot.
 * Plain three.js, loaded lazily so signed-in users never download it. No external images: each model gets
 * its own colourful reflection map painted on a canvas, which is where most of the look comes from.
 */
import { useEffect, useRef } from "react";
import * as THREE from "three";

export type SceneKind = "ring" | "pie" | "knot" | "gyro";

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
  knot: { stops: [[0, "#3a18d0"], [0.45, "#1a1280"], [1, "#0a0540"]], blobs: [] },
  gyro: { stops: [[0, "#3a18d0"], [0.45, "#1a1280"], [1, "#0a0540"]], blobs: [] },
};

/* ------------------------------------------------------------------ ring */
/** A rope-like ring: the tube has spiral ridges, so spinning it makes the ridges flow around the ring. */
export function ringGeometry(R = 1.5, a0 = 0.72, b0 = 0.5, around = 264, tube = 144, lobes = 6, twists = 11, depth = 0.17) {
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
    idx.push(a, d, b, b, d, c); // wound so the faces look outwards: the front wall must be the one that is drawn
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals();
  return g;
}

function buildRing() {
  const group = new THREE.Group();
  const geo = ringGeometry();
  const mat = new THREE.MeshPhysicalMaterial({
    color: 0xffffff, metalness: 1, roughness: 0.1, envMapIntensity: 1.9,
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

/* ------------------------------------------------------------------ knot */
/** A twisted chrome rope tied in a trefoil knot: same finish as the ring, smaller and denser. */
export function knotGeometry(segs = 320, tube = 112, r = 0.36, lobes = 5, twists = 9, depth = 0.16) {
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
    idx.push(a, d, b, b, d, c); // wound so the faces look outwards: the front wall must be the one that is drawn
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

/* ------------------------------------------------------------------ gyro */
/** Three nested chrome rings turning on different axes around a bright core, like a gyroscope. */
function buildGyro() {
  const group = new THREE.Group(); const geos: THREE.BufferGeometry[] = [];
  const mat = new THREE.MeshPhysicalMaterial({
    color: 0xffffff, metalness: 1, roughness: 0.15, envMapIntensity: 1.9,
    iridescence: 0.55, iridescenceIOR: 1.35, iridescenceThicknessRange: [120, 520], clearcoat: 0.4, clearcoatRoughness: 0.08,
  });
  const core = new THREE.IcosahedronGeometry(0.5, 5); geos.push(core);
  const coreMat = new THREE.MeshPhysicalMaterial({ color: 0xffffff, metalness: 0.2, roughness: 0.05, envMapIntensity: 2.6, clearcoat: 1, iridescence: 1, iridescenceIOR: 1.5, iridescenceThicknessRange: [200, 800] });
  group.add(new THREE.Mesh(core, coreMat));
  const spec: [number, number, number, number, number][] = [[2.15, 0.24, 5, 9, 0.2], [1.62, 0.22, 5, -7, 0.2], [1.12, 0.2, 4, 6, 0.2]]; // radius, tube, lobes, twists, ridge depth
  const rings = spec.map(([R, r, lobes, twists, depth]) => {
    const g = ringGeometry(R, r, r, 208, 72, lobes, twists, depth); geos.push(g);
    const holder = new THREE.Group(); holder.add(new THREE.Mesh(g, mat)); group.add(holder); return holder;
  });
  return {
    group, dispose: () => { geos.forEach((g) => g.dispose()); mat.dispose(); coreMat.dispose(); },
    update: (t: number, px: number, py: number) => {
      rings[0].rotation.set(t * 0.35, 0, 0.3);                  // each ring turns on its own axis
      rings[1].rotation.set(0.4, t * 0.5, t * 0.15);
      rings[2].rotation.set(t * 0.2, 0.3, t * 0.65);
      group.rotation.y = px * 0.35 + Math.sin(t * 0.3) * 0.2; group.rotation.x = py * 0.25 + 0.15;
    },
  };
}

/* ------------------------------------------------------------- component */
const LIGHTS: Record<SceneKind, { ambient: [number, number]; key: [number, number, [number, number, number]] }> = {
  ring: { ambient: [0xffffff, 0], key: [0xffffff, 0, [0, 0, 1]] },
  pie: { ambient: [0xffffff, 0.6], key: [0xfff0ff, 0.9, [-3, 5, 4]] },
  knot: { ambient: [0xffffff, 0], key: [0xffffff, 0, [0, 0, 1]] },
  gyro: { ambient: [0xffffff, 0], key: [0xffffff, 0, [0, 0, 1]] },
};
/** Bounding radius of models that must never be cropped by their box; the camera backs off until they fit. */
const FIT: Partial<Record<SceneKind, number>> = { ring: 2.3, pie: 2.3, knot: 2.4, gyro: 2.7 };
/** Lowest render resolution (as a fraction of the screen's pixels) before the animation is slowed to 30 fps instead. */
const MIN_RATIO = 0.6;
const CAMERA_Z: Record<SceneKind, number> = { ring: 7.6, pie: 7.8, knot: 7.4, gyro: 8.4 };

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
    scene.environment = makeEnvironment(renderer, SKY[kind === "knot" || kind === "gyro" ? "ring" : kind]);
    const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 60); camera.position.set(0, 0, CAMERA_Z[kind]);
    const obj = kind === "ring" ? buildRing() : kind === "pie" ? buildPie() : kind === "gyro" ? buildGyro() : buildKnot();
    scene.add(obj.group);
    const L = LIGHTS[kind];
    scene.add(new THREE.AmbientLight(L.ambient[0], L.ambient[1]));
    const key = new THREE.DirectionalLight(L.key[0], L.key[1]); key.position.set(...L.key[2]); scene.add(key);

    const resize = () => { const w = el.clientWidth || 1, h = el.clientHeight || 1; renderer.setSize(w, h, false); camera.aspect = w / h;
      const fit = FIT[kind];
      if (fit) { const half = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)); camera.position.z = (fit * 1.1) / (half * Math.min(1, camera.aspect)); }
      camera.updateProjectionMatrix(); };
    const ro = new ResizeObserver(resize); ro.observe(el); resize();

    let px = 0, py = 0, tx = 0, ty = 0;
    const onMove = (e: PointerEvent) => { tx = (e.clientX / window.innerWidth - 0.5) * 2; ty = (e.clientY / window.innerHeight - 0.5) * 2; };
    window.addEventListener("pointermove", onMove, { passive: true });

    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const clock = new THREE.Clock(); let t = 0.6, raf = 0, visible = true, ratio = renderer.getPixelRatio();
    // Keeps the page smooth on weak graphics: first drop the resolution, and if even that is not enough draw at 30 fps.
    let frames = 0, slow = 0, capped = false, lastDraw = 0; const samples: number[] = [];
    const frame = (now: number) => {
      raf = 0; if (!visible || document.hidden) return;
      if (capped && now - lastDraw < 30) { raf = requestAnimationFrame(frame); return; }
      lastDraw = now;
      const dt = clock.getDelta(); t += Math.min(dt, 0.05);
      if (++frames > 12 && dt < 0.25) { // the first frames pay for compiling shaders, and a long pause is not slowness
        samples.push(dt);
        if (samples.length === 30) {
          const median = samples.sort((a, b) => a - b)[15]; samples.length = 0;
          slow = median > 0.022 ? slow + 1 : 0; // cannot hold 60 fps; one busy moment (page load, route change) is forgiven
          if (slow >= 2 || median > 0.06) {
            slow = 0;
            if (ratio > MIN_RATIO) { ratio = Math.max(MIN_RATIO, ratio - (median > 0.04 ? 0.5 : 0.25)); renderer.setPixelRatio(ratio); resize(); }
            else capped = true;
          }
        }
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
