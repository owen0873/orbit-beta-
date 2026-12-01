import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";

const GlassScene = lazy(() => import("./GlassScene"));

function Nav() {
  return (
    <header className="m-nav">
      <a href="#top" className="m-brand"><span className="brand-mark"><i /></span>ORBIT</a>
      <nav>
        <a href="#how" className="m-link">How it works</a>
        <a href="#offers" className="m-link">What we offer</a>
        <Link to="/signup" className="m-pill">Sign up</Link>
        <Link to="/login" className="m-pill">Log in</Link>
      </nav>
    </header>
  );
}

function Foot() {
  return <footer className="m-foot"><span>© ORBIT</span><a href="#how">How it works</a><a href="#offers">What we offer</a><Link to="/login">Log in</Link></footer>;
}

const steps = [
  { n: "01", t: "Bring it in", d: "Create a workspace and load it with a labelled sample company, or connect sources as they become available. Each workspace is its own sealed space." },
  { n: "02", t: "Organise it", d: "Customers, subscriptions, payments, refunds and expenses are stored as separate, linked records, so one customer's history is always one click away." },
  { n: "03", t: "Make sense of it", d: "Revenue, retention and customer views are calculated from those records on demand. Filters live in the address bar, so any view can be shared exactly." },
];
const different = [
  { t: "Honest numbers", d: "Money in different currencies is never added together, and sample data is always clearly labelled as sample." },
  { t: "Yours alone", d: "Row-level security and workspace roles decide who can read or change anything. Secret keys never reach the browser." },
  { t: "Charts you shape", d: "Pick the chart type, grouping and range, and ORBIT remembers your layout on your device." },
  { t: "No black box", d: "Every figure comes from records you can open and inspect, not a hidden model." },
];
const offers = [
  { t: "Revenue", d: "Net revenue, MRR, ARR, expenses and profit, compared with the previous period and broken down by product, source or type." },
  { t: "Customers", d: "Every customer, what they have paid and how long they stay, with retention laid out cohort by cohort." },
  { t: "Charts you shape", d: "Switch the chart type, grouping and range. ORBIT remembers your layout on your device." },
  { t: "Workspaces & security", d: "A sealed workspace per business, with owner, admin and viewer roles and row-level security on every table." },
  { t: "Sample company", d: "Explore a clearly labelled sample business with 14 months of history before you connect anything real." },
];

/**
 * The tiles share ONE knot model. It is created once and glides from tile to tile, so hovering never has to
 * rebuild anything (rebuilding a WebGL scene on every hover is what made it stutter).
 */
function Offers() {
  const [active, setActive] = useState(0);
  const activeRef = useRef(0);
  const box = useRef<HTMLDivElement>(null), model = useRef<HTMLDivElement>(null), tiles = useRef<(HTMLElement | null)[]>([]);
  const pos = useRef({ x: 0, y: 0, ready: false }), raf = useRef(0), until = useRef(0), timer = useRef(0);

  const tick = () => {
    raf.current = 0;
    const c = box.current, m = model.current, t = tiles.current[activeRef.current]; if (!c || !m || !t) return;
    const cr = c.getBoundingClientRect(), tr = t.getBoundingClientRect(), p = pos.current;
    const tx = tr.right - cr.left - m.offsetWidth + 6, ty = tr.top - cr.top + 4;
    if (!p.ready) { p.x = tx; p.y = ty; p.ready = true; } else { p.x += (tx - p.x) * 0.2; p.y += (ty - p.y) * 0.2; }
    m.style.transform = `translate3d(${p.x}px,${p.y}px,0)`;
    if (performance.now() < until.current || Math.abs(tx - p.x) > 0.5 || Math.abs(ty - p.y) > 0.5) raf.current = requestAnimationFrame(tick);
  };
  const kick = () => { until.current = performance.now() + 900; if (!raf.current) raf.current = requestAnimationFrame(tick); };

  useLayoutEffect(() => {
    const c = box.current; if (!c) return;
    const fit = () => { // size the model once per layout change, never during the tile animation
      const m = model.current; if (!m) return;
      const W = c.clientWidth, row = window.innerWidth > 900;
      const size = Math.round(Math.min(row ? 0.92 * 1.7 * (W - 88) / 5.7 : W * 0.6, 420));
      m.style.width = m.style.height = `${size}px`; pos.current.ready = false; kick();
    };
    const ro = new ResizeObserver(fit); ro.observe(c); fit();
    return () => { ro.disconnect(); cancelAnimationFrame(raf.current); window.clearTimeout(timer.current); };
  }, []);
  useLayoutEffect(() => { activeRef.current = active; kick(); }, [active]);

  const pick = (i: number, delay = 70) => { window.clearTimeout(timer.current); timer.current = window.setTimeout(() => setActive(i), delay); };
  useEffect(() => () => window.clearTimeout(timer.current), []);

  return (
    <section id="offers" className="m-section m-offer">
      <h2 className="m-offer-title">What ORBIT <b>offers</b></h2>
      <p className="m-offer-lead">Revenue, customer and engineering intelligence in one calm place, built so every number can be traced back to a record you can open.</p>
      <h3 className="m-offer-sub">Explore our solutions</h3>
      <div className="m-tiles" ref={box}>
        {offers.map((o, i) => (
          <article key={o.t} ref={(el) => { tiles.current[i] = el; }} className={`m-tile${i === active ? " on" : ""}`} tabIndex={0}
            onMouseEnter={() => pick(i)} onFocus={() => pick(i, 0)} onClick={() => pick(i, 0)}>
            <span className="m-plus" aria-hidden="true">+</span>
            <div className="m-tile-body"><h3>{o.t}</h3><p>{o.d}</p></div>
          </article>
        ))}
        <div className="m-tile-model" ref={model}><Suspense fallback={null}><GlassScene kind="knot" /></Suspense></div>
      </div>
      <div className="m-actions center"><Link to="/signup" className="m-pill big">Create your workspace</Link></div>
    </section>
  );
}

export function Landing() {
  return (
    <div className="m-page" id="top">
      <Nav />
      <section className="m-hero">
        <Suspense fallback={null}><GlassScene kind="ring" className="m-canvas" /></Suspense>
        <h1 className="m-title"><span>revenue</span><span>&amp; customers</span><span>in orbit</span></h1>
        <p className="m-sub">One calm place for the numbers that run your business, kept honest by design.</p>
        <a href="#how" className="m-pill read">Read more <b>↓</b></a>
      </section>

      <section id="how" className="m-section m-split">
        <div>
          <p className="m-eyebrow">How it works</p>
          <h2 className="m-h1">how do we manage data?</h2>
          <p className="m-lead">Every payment, customer, refund and cost lands in one tidy structure, scoped to your workspace and protected by row-level security. You see the same numbers we do.</p>
          <div className="m-actions"><Link to="/signup" className="m-pill">Try sample data</Link></div>
        </div>
        <Suspense fallback={null}><GlassScene kind="pie" className="m-canvas-pie" /></Suspense>
      </section>
      <section className="m-section">
        <div className="m-grid3">
          {steps.map((s) => <article key={s.n} className="glass"><span className="m-num">{s.n}</span><h3>{s.t}</h3><p>{s.d}</p></article>)}
        </div>
      </section>
      <section className="m-section">
        <p className="m-eyebrow">What makes us special</p>
        <h2 className="m-h2">built to be believed</h2>
        <div className="m-grid4">
          {different.map((s) => <article key={s.t} className="glass"><h3>{s.t}</h3><p>{s.d}</p></article>)}
        </div>
        <p className="m-note">Available in this version: revenue and customer analytics on sample data. Live payment connections and deployment tracking are on the way.</p>
      </section>

      <Offers />
      <Foot />
    </div>
  );
}
