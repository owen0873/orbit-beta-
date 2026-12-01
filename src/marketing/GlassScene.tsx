/**
 * The two glass 3D models (a twisted ring and a pie whose slices rise and fall).
 * Plain three.js, loaded lazily so signed-in users never download it. No external assets: the colourful
 * reflections come from a small environment scene built in code.
 */
import { useEffect, useRef } from "react";
import * as THREE from "three";

export type SceneKind = "ring" | "pie" | "discs" | "crystal";

function makeEnvironment(renderer: THREE.WebGLRenderer) {
  const env = new THREE.Scene();
  env.add(new THREE.Mesh(new THREE.BoxGeometry(40, 40, 40), new THREE.MeshBasicMaterial({ color: 0x080618, side: THREE.BackSide })));
  const panel = (rgb: [number, number, number], w: number, h: number, pos: [number, number, number]) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(...rgb), side: THREE.DoubleSide }));
    m.position.set(...pos); m.lookAt(0, 0, 0); env.add(m);
  };
  panel([7, 0.7, 4.5], 9, 3.2, [-9, 4, 6]);     // magenta
  panel([0.5, 1.4, 8], 9, 3.5, [9, -2, 5]);     // blue
  panel([0.3, 5, 5.5], 7, 2.2, [0, -9, 3]);     // cyan
  panel([8, 8, 9], 12, 2, [0, 11, -3]);         // white strip
  panel([4.5, 0.6, 8], 7, 4, [-9, -4, -6]);     // violet
  panel([1.2, 3.2, 7], 5, 5, [8, 6, -6]);       // indigo
  const pm = new THREE.PMREMGenerator(renderer);
  const tex = pm.fromScene(env, 0.02).texture;
  pm.dispose();
  env.traverse((o) => { const m = o as THREE.Mesh; if (m.geometry) m.geometry.dispose(); (m.material as THREE.Material | undefined)?.dispose(); });
  return tex;
}

/** A torus whose tube has spiral ridges, so spinning it makes the ridges flow around the ring. */
function ringGeometry(R = 1.5, r = 0.5, around = 220, tube = 64) {
  const pos: number[] = []; const idx: number[] = [];
  for (let i = 0; i < around; i++) {
    const u = (i / around) * Math.PI * 2;
    for (let j = 0; j < tube; j++) {
      const v = (j / tube) * Math.PI * 2;
      const ridge = 1 + 0.2 * Math.cos(3 * v + 7 * u);
      const a = r * 1.25 * ridge, b = r * 0.85 * ridge;
      const rad = R + a * Math.cos(v);
      pos.push(rad * Math.cos(u), b * Math.sin(v), rad * Math.sin(u));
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
    color: 0xf4efff, metalness: 0.05, roughness: 0.08, ior: 1.6, reflectivity: 0.9,
    iridescence: 1, iridescenceIOR: 1.4, iridescenceThicknessRange: [150, 950], clearcoat: 1, clearcoatRoughness: 0.04, envMapIntensity: 3.0,
  });
  const mesh = new THREE.Mesh(geo, mat);
  group.add(mesh);
  group.rotation.set(1.0, 0, -0.35);
  return {
    group, dispose: () => { geo.dispose(); mat.dispose(); },
    update: (t: number, px: number, py: number) => {
      mesh.rotation.y = t * 0.55;                      // the spin
      group.rotation.x = 1.0 + Math.sin(t * 0.35) * 0.1 + py * 0.15;
      group.rotation.z = -0.35 + Math.cos(t * 0.3) * 0.06 + px * 0.12;
    },
  };
}

function buildPie() {
  const group = new THREE.Group();
  const values = [0.30, 0.24, 0.19, 0.15, 0.12];
  const R = 1.7, depth = 0.55, gap = 0.035;
  const mats: THREE.Material[] = []; const geos: THREE.BufferGeometry[] = [];
  const slices: { mesh: THREE.Mesh; dir: THREE.Vector3; phase: number; amp: number }[] = [];
  let a0 = Math.PI * 0.1;
  values.forEach((v, i) => {
    const a1 = a0 + v * Math.PI * 2;
    const s = new THREE.Shape(); s.moveTo(0, 0); s.absarc(0, 0, R, a0 + gap, a1 - gap, false); s.lineTo(0, 0);
    const g = new THREE.ExtrudeGeometry(s, { depth, bevelEnabled: true, bevelSize: 0.05, bevelThickness: 0.06, bevelSegments: 4, curveSegments: 32 });
    g.rotateX(-Math.PI / 2); geos.push(g);
    const m = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color().setHSL(0.58 + i * 0.07, 0.8, 0.55), metalness: 0.15, roughness: 0.08, ior: 1.5,
      iridescence: 1, iridescenceIOR: 1.35, iridescenceThicknessRange: [120, 700], clearcoat: 1, clearcoatRoughness: 0.03, envMapIntensity: 1.7,
    });
    mats.push(m);
    const mesh = new THREE.Mesh(g, m);
    const mid = (a0 + a1) / 2;
    group.add(mesh);
    slices.push({ mesh, dir: new THREE.Vector3(Math.cos(mid), 0, -Math.sin(mid)), phase: i * 1.35, amp: 0.3 + (i % 3) * 0.08 });
    a0 = a1;
  });
  group.rotation.set(0.95, 0, 0.18);
  return {
    group, dispose: () => { geos.forEach((g) => g.dispose()); mats.forEach((m) => m.dispose()); },
    update: (t: number, px: number, py: number) => {
      slices.forEach((s, i) => {
        const h = Math.sin(t * 1.05 + s.phase) * s.amp;                    // the slices rise and fall
        s.mesh.position.set(s.dir.x * (0.05 + Math.max(0, h) * 0.2), h, s.dir.z * (0.05 + Math.max(0, h) * 0.2));
        void i;
      });
      group.rotation.y = Math.sin(t * 0.3) * 0.35 + px * 0.2;
      group.rotation.x = 0.95 + py * 0.12;
    },
  };
}


function glassMat(hue: number, extra: Partial<THREE.MeshPhysicalMaterialParameters> = {}) {
  return new THREE.MeshPhysicalMaterial({
    color: new THREE.Color().setHSL(hue, 0.75, 0.6), metalness: 0.15, roughness: 0.08, ior: 1.5, reflectivity: 0.9,
    iridescence: 1, iridescenceIOR: 1.4, iridescenceThicknessRange: [150, 850], clearcoat: 1, clearcoatRoughness: 0.04, envMapIntensity: 2.6, ...extra,
  });
}

/** A curve of glass lenses. A wave runs down the line: each one tips, lifts and turns slightly after the last. */
function buildDiscs() {
  const group = new THREE.Group();
  const N = 9; const geos: THREE.BufferGeometry[] = []; const mats: THREE.Material[] = [];
  const items: { m: THREE.Mesh; base: THREE.Vector3; s: number }[] = [];
  for (let i = 0; i < N; i++) {
    const k = i / (N - 1);
    const r = 1.0 - k * 0.66;
    const g = new THREE.CylinderGeometry(r, r, 0.16, 72, 1); geos.push(g);
    const mat = glassMat(0.78 + k * 0.07, { color: new THREE.Color().setHSL(0.8 + k * 0.06, 0.9, 0.62), metalness: 0.0, envMapIntensity: 3.4 }); mats.push(mat);
    const m = new THREE.Mesh(g, mat);
    const base = new THREE.Vector3(-0.85 + 2.3 * Math.pow(k, 1.45), 2.0 - 4.2 * Math.pow(k, 0.9), -k * 0.3);
    m.position.copy(base); group.add(m); items.push({ m, base, s: r });
  }
  group.rotation.set(0, 0, 0);
  return {
    group, dispose: () => { geos.forEach((g) => g.dispose()); mats.forEach((m) => m.dispose()); },
    update: (t: number, px: number, py: number) => {
      items.forEach(({ m, base }, i) => {
        const w = t * 1.5 - i * 0.55;
        m.rotation.x = 1.15 + Math.sin(w) * 0.5 + py * 0.15;           // tip back and forth
        m.rotation.z = Math.cos(w * 0.7) * 0.35 + px * 0.15;           // lean
        m.rotation.y = t * 0.35 + i * 0.4;                             // slow turn
        m.position.y = base.y + Math.sin(w) * 0.16;                    // lift
        m.position.x = base.x + Math.cos(w * 0.8) * 0.07;
        const sc = 1 + Math.sin(w + 1) * 0.04; m.scale.set(sc, 1, sc);  // breathe
      });
      group.rotation.z = Math.sin(t * 0.4) * 0.04; group.position.x = px * 0.12;
    },
  };
}

/** A faceted crystal. It turns, floats, and its faces drift apart and snap back together in a slow pulse. */
function buildCrystal() {
  const group = new THREE.Group(); const geos: THREE.BufferGeometry[] = []; const mats: THREE.Material[] = [];
  const base = new THREE.IcosahedronGeometry(1.75, 0).toNonIndexed();
  const pos = base.getAttribute("position"); const faces: { m: THREE.Mesh; n: THREE.Vector3; phase: number }[] = [];
  for (let f = 0; f < pos.count / 3; f++) {
    const a = new THREE.Vector3().fromBufferAttribute(pos, f * 3), b = new THREE.Vector3().fromBufferAttribute(pos, f * 3 + 1), c = new THREE.Vector3().fromBufferAttribute(pos, f * 3 + 2);
    const centre = a.clone().add(b).add(c).divideScalar(3), n = centre.clone().normalize();
    // a thin triangular prism per face, so every facet has real glass thickness
    const sh = new THREE.Shape();
    const e1 = b.clone().sub(a).normalize(), e2 = n.clone().cross(e1).normalize();
    const to2 = (v: THREE.Vector3) => new THREE.Vector2(v.clone().sub(centre).dot(e1), v.clone().sub(centre).dot(e2));
    const pa = to2(a), pb = to2(b), pc = to2(c); sh.moveTo(pa.x, pa.y); sh.lineTo(pb.x, pb.y); sh.lineTo(pc.x, pc.y); sh.closePath();
    const g = new THREE.ExtrudeGeometry(sh, { depth: 0.22, bevelEnabled: true, bevelSize: 0.03, bevelThickness: 0.04, bevelSegments: 2 }); geos.push(g);
    const mat = glassMat(0.68 + (f % 5) * 0.06, { color: new THREE.Color().setHSL(0.68 + (f % 5) * 0.06, 0.8, 0.72), metalness: 0.0, envMapIntensity: 3.4 }); mats.push(mat);
    const mesh = new THREE.Mesh(g, mat);
    const basis = new THREE.Matrix4().makeBasis(e1, e2, n); mesh.quaternion.setFromRotationMatrix(basis);
    mesh.position.copy(centre).addScaledVector(n, -0.11);
    group.add(mesh); faces.push({ m: mesh, n, phase: f * 0.7 });
  }
  base.dispose();
  const home = faces.map((f) => f.m.position.clone());
  return {
    group, dispose: () => { geos.forEach((g) => g.dispose()); mats.forEach((m) => m.dispose()); },
    update: (t: number, px: number, py: number) => {
      const burst = Math.pow(Math.max(0, Math.sin(t * 0.8)), 2);        // 0 -> 1 -> 0, faces drift apart
      faces.forEach((f, i) => { f.m.position.copy(home[i]).addScaledVector(f.n, burst * (0.22 + 0.08 * Math.sin(f.phase + t))); });
      group.rotation.y = t * 0.45 + px * 0.3; group.rotation.x = 0.35 + Math.sin(t * 0.5) * 0.2 + py * 0.2; group.rotation.z = Math.sin(t * 0.3) * 0.15;
      group.position.y = Math.sin(t * 0.9) * 0.12;                      // float
    },
  };
}

export default function GlassScene({ kind, className }: { kind: SceneKind; className?: string }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = host.current; if (!el) return;
    let renderer: THREE.WebGLRenderer;
    try { renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" }); } catch { return; }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.15;
    renderer.domElement.style.cssText = "width:100%;height:100%;display:block";
    el.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.environment = makeEnvironment(renderer);
    const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 60); camera.position.set(0, 0, kind === "ring" ? 7.6 : kind === "crystal" ? 9.6 : kind === "discs" ? 10.4 : 8.2);
    const obj = kind === "ring" ? buildRing() : kind === "pie" ? buildPie() : kind === "discs" ? buildDiscs() : buildCrystal();
    scene.add(obj.group);
    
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
      if (n === 40) { // too slow? render at lower resolution (keeps the same look, just fewer pixels)
        if (acc / n > 0.026 && ratio > 1) { ratio = Math.max(1, ratio - 0.25); renderer.setPixelRatio(ratio); resize(); }
        acc = 0; n = 0;
      }
      px += (tx - px) * 0.05; py += (ty - py) * 0.05;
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
