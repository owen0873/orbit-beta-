import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";

import { LOGOS } from "./logos";
import { ThemeToggle, usePublicTheme } from "./theme";
import { BrandMark } from "../components/BrandMark";
const GlassScene = lazy(() => import("./GlassScene"));

function Nav() {
  return (
    <header className="m-nav">
      <Link to="/" className="m-brand"><BrandMark />BLOOM</Link>
      <nav>
        <Link to={{ pathname: "/", hash: "#how" }} className="m-link">How it works</Link>
        <Link to={{ pathname: "/", hash: "#offers" }} className="m-link">What we offer</Link>
        <Link to={{ pathname: "/", hash: "#development" }} className="m-link">Engineering</Link>
        <ThemeToggle />
        <Link to="/signup" className="m-pill">Sign up</Link>
        <Link to="/login" className="m-pill">Log in</Link>
      </nav>
    </header>
  );
}

function Foot() {
  return <footer className="m-foot"><span>© BLOOM</span><Link to={{ pathname: "/", hash: "#how" }}>How it works</Link><Link to={{ pathname: "/", hash: "#offers" }}>What we offer</Link><Link to={{ pathname: "/", hash: "#development" }}>Engineering</Link><Link to="/login">Log in</Link><a href="/privacy.html">Privacy</a><a href="/terms.html">Terms</a></footer>;
}

const steps = [
  { n: "01", t: "Collect", d: "Start with a labelled sample company today. Live sources, beginning with Stripe, are on the way and will feed the same workspace." },
  { n: "02", t: "Organise", d: "Customers, subscriptions, payments, refunds and expenses become linked records in your own workspace, so a customer's full history is one click away." },
  { n: "03", t: "Understand", d: "Revenue, MRR, retention, churn and lifetime value are calculated from those records on demand. Every filter is saved in the page address." },
];
const different = [
  { t: "Honest numbers", d: "Currencies are never added together, and sample data is always labelled. A workspace with no data shows none." },
  { t: "Traceable figures", d: "Every figure comes from records you can open. Where a number is an estimate, BLOOM labels it as one." },
  { t: "Private by design", d: "Each business gets its own workspace, and row-level security on every table keeps everyone else out." },
  { t: "Shareable views", d: "Filters live in the page address, so any view can be bookmarked or sent as a link, and charts remember your layout." },
];
const offers = [
  { t: "Revenue intelligence", d: "Net revenue, MRR, ARR, expenses and profit, with growth against the previous period and breakdowns by product, source or type." },
  { t: "Customer intelligence", d: "Every customer record, with retention, churn and lifetime value, and cohort charts that show who stays and who slips away." },
  { t: "Engineering intelligence", d: "Planned. Deployments and delivery rhythm from GitHub Actions, set beside revenue so every release can be read against its impact." },
  { t: "Business intelligence", d: "Trends, comparisons and a revenue forecast in one place. Compare with the previous period or last year, and shape any chart to your question." },
  { t: "Sample company", d: "Try the dashboards on a clearly labelled company with 14 months of history, in a separate read-only workspace. Every number in it is invented." },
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
      const size = Math.round(row ? Math.min(0.92 * 1.7 * (W - 88) / 5.7, 420) : Math.min(W * 0.6, 240)); // stacked tiles: capped so the shape never reaches the open tile's text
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
      <h2 className="m-offer-title">What BLOOM <b>offers</b></h2>
      <p className="m-offer-lead">One workspace for revenue, customer and engineering intelligence, with every number traceable to a record you can open.</p>
      <h3 className="m-offer-sub">Explore what's inside</h3>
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

/** Thin glass-logo bar under the hero: the services BLOOM is built to connect to. Scrolls sideways when it doesn't fit. */
function Connects() {
  return (
    <section className="m-connect" aria-label="Services BLOOM is planned to connect to">
      <svg width="0" height="0" aria-hidden="true" focusable="false" style={{ position: "absolute" }}>
        <defs>
          <linearGradient id="logo-glass" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#ffffff" stopOpacity=".95" />
            <stop offset=".5" stopColor="#d9d2ff" stopOpacity=".5" />
            <stop offset="1" stopColor="#ffffff" stopOpacity=".22" />
          </linearGradient>
        </defs>
      </svg>
      <div className="m-connect-in">
        <p className="m-connect-label">Planned connections</p>
        <ul className="m-logos">
          {LOGOS.map((l) => {
            const [, , w, h] = l.vb.split(" ").map(Number);
            return (
              <li key={l.name} className="m-logo" style={{ ["--tint" as string]: l.tint }} title={l.name}>
                <svg viewBox={l.vb} role="img" aria-label={l.name} style={{ width: w * l.k, height: h * l.k }}><path d={l.path} fill="url(#logo-glass)" stroke="rgba(255,255,255,.55)" strokeWidth=".25" /></svg>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}

export function Landing() {
  const theme = usePublicTheme();
  const { hash, key } = useLocation();
  useEffect(() => { // nav links arrive as /#how, /#offers or /#development
    if (!hash) { window.scrollTo(0, 0); return; }
    const id = window.setTimeout(() => document.querySelector(hash)?.scrollIntoView({ behavior: "smooth" }), 80);
    return () => window.clearTimeout(id);
  }, [hash, key]);
  return (
    <div className="m-page" id="top" data-theme={theme}>
      <Nav />
      <section className="m-hero">
        <Suspense fallback={null}><GlassScene kind="ring" className="m-canvas" /></Suspense>
        <h1 className="m-title"><span>your whole</span><span>business</span><span>in one place</span></h1>
        <p className="m-sub">BLOOM is a business intelligence platform for founders and businesses, connecting revenue, customers and engineering.</p>
        <a href="#how" className="m-pill read">See how <b>↓</b></a>
      </section>

      <Connects />

      <section id="how" className="m-section m-split">
        <div>
          <p className="m-eyebrow">How it works</p>
          <h2 className="m-h1">collect, organise, understand</h2>
          <p className="m-lead">Your payments, subscriptions, customers and expenses live in different places. BLOOM brings them into one workspace and works out the numbers that matter.</p>
          <div className="m-actions"><Link to="/signup" className="m-pill">Explore the sample company</Link></div>
        </div>
        <Suspense fallback={null}><GlassScene kind="pie" className="m-canvas-pie" /></Suspense>
      </section>
      <section className="m-section">
        <div className="m-grid3">
          {steps.map((s) => <article key={s.n} className="glass"><span className="m-num">{s.n}</span><h3>{s.t}</h3><p>{s.d}</p></article>)}
        </div>
      </section>
      <section className="m-section">
        <p className="m-eyebrow">Why you can trust it</p>
        <h2 className="m-h2">built to be believed</h2>
        <div className="m-grid4">
          {different.map((s) => <article key={s.t} className="glass"><h3>{s.t}</h3><p>{s.d}</p></article>)}
        </div>
        <p className="m-note">Available today: revenue and customer analytics on a labelled sample company. Live payment connections and engineering intelligence are still being built.</p>
      </section>

      <Offers />
      <DevelopmentSections />
      <Foot />
    </div>
  );
}

/* ------------------------------------------------------------ development */
const devOffers = [
  { s: "planned", t: "Deployment timeline", d: "Every deploy from your GitHub Actions workflows on one timeline, with who shipped it, when, and whether it passed." },
  { s: "planned", t: "Deploys beside revenue", d: "See each release marked on your revenue and customer charts, so \"what changed?\" has an answer you can point at." },
  { s: "planned", t: "Delivery rhythm", d: "How often you ship and how long changes take to land, calculated from the deploys BLOOM records." },
  { s: "live", t: "A foundation you can trust", d: "A standard Postgres database, row-level security on every table, workspace roles and no secret keys in the browser." },
];
const devSteps = [
  { n: "01", t: "Connect GitHub", d: "Add a workflow step to your repository that reports each deployment to your workspace." },
  { n: "02", t: "BLOOM records deploys", d: "Each deploy becomes a record next to your revenue and customer data, in the same sealed workspace." },
  { n: "03", t: "Read the impact", d: "Compare periods before and after a release and see what moved, on the charts you already use." },
];
const solid = [
  "Revenue: MRR, ARR, expenses and profit",
  "Customers: retention, churn and lifetime value",
  "A labelled sample company, 14 months deep",
  "Charts you can reshape, compare and share",
  "Row-level security on every table",
];

function useInView<T extends HTMLElement>() {
  const ref = useRef<T>(null); const [on, setOn] = useState(false);
  useEffect(() => {
    const el = ref.current; if (!el) return;
    const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) { setOn(true); io.disconnect(); } }, { threshold: 0.25 });
    io.observe(el); return () => io.disconnect();
  }, []);
  return [ref, on] as const;
}

/** An illustrative mock-up of the planned feature: deploys marked on a revenue line. Not real data. */
function ImpactPreview() {
  const [ref, on] = useInView<HTMLDivElement>();
  const pts: [number, number][] = [[0, 210], [60, 200], [120, 205], [180, 170], [240, 176], [300, 150], [360, 158], [420, 118], [480, 124], [540, 96], [600, 104], [660, 70], [720, 60], [780, 48]];
  const line = pts.map(([x, y], i) => `${i ? "L" : "M"}${x} ${y}`).join(" ");
  const pins = [{ x: 180, l: "Deploy A" }, { x: 420, l: "Deploy B" }, { x: 660, l: "Deploy C" }];
  return (
    <div ref={ref} className={`m-preview glass${on ? " in" : ""}`}>
      <div className="m-preview-head"><span>Net revenue</span><span className="m-chip soon">Illustrative mock-up</span></div>
      <svg viewBox="0 0 800 260" role="img" aria-label="Illustrative chart: a revenue line with three deploy markers">
        <defs>
          <linearGradient id="pv-fill" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stopColor="#a78bfa" stopOpacity=".45" /><stop offset="1" stopColor="#a78bfa" stopOpacity="0" /></linearGradient>
          <linearGradient id="pv-line" x1="0" x2="1"><stop offset="0" stopColor="#6d7bff" /><stop offset="1" stopColor="#f472b6" /></linearGradient>
        </defs>
        {[60, 120, 180, 240].map((y) => <line key={y} x1="0" x2="800" y1={y} y2={y} className="pv-grid" />)}
        <path d={`${line} L780 260 L0 260 Z`} fill="url(#pv-fill)" className="pv-area" />
        <path d={line} fill="none" stroke="url(#pv-line)" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" pathLength={1} className="pv-line" />
        {pins.map((p, i) => (
          <g key={p.l} className="pv-pin" style={{ animationDelay: `${0.9 + i * 0.35}s` }}>
            <line x1={p.x} x2={p.x} y1="30" y2="260" className="pv-drop" />
            <circle cx={p.x} cy="30" r="9" className="pv-dot" />
            <text x={p.x} y="14" textAnchor="middle" className="pv-label">{p.l}</text>
          </g>
        ))}
      </svg>
      <p className="m-note left">Shown to explain the planned feature. These are not real numbers.</p>
    </div>
  );
}

/** The development story, shown as the last part of the one-scroll landing page. */
function DevelopmentSections() {
  return (
    <>
      <section id="development" className="m-section m-split m-dev-hero">
        <div>
          <p className="m-eyebrow">Engineering intelligence</p>
          <h2 className="m-h1">ship with the numbers in view</h2>
          <p className="m-lead">Deploys sit in one tool, revenue in another and customers in a third, so it's hard to say what a release changed. BLOOM is being built to put them on one timeline.</p>
          <div className="m-actions"><Link to="/signup" className="m-pill solid">Get started</Link><a href="#dev-offer" className="m-pill">What's coming</a></div>
        </div>
        <Suspense fallback={null}><GlassScene kind="gyro" className="m-canvas-gyro" /></Suspense>
      </section>

      <section id="dev-offer" className="m-section">
        <p className="m-eyebrow">What's planned for engineering</p>
        <h2 className="m-h2">from deploy to dollars</h2>
        <div className="m-grid2 m-dev-grid">
          {devOffers.map((o) => (
            <article key={o.t} className="glass m-dev-card">
              <span className={`m-chip ${o.s}`}>{o.s === "live" ? "Available now" : "Planned"}</span>
              <h3>{o.t}</h3><p>{o.d}</p>
            </article>
          ))}
        </div>
      </section>

      <section className="m-section m-split">
        <div>
          <p className="m-eyebrow">How it will work</p>
          <h2 className="m-h2">three steps, no new dashboard to learn</h2>
          <ol className="m-steps">{devSteps.map((s) => <li key={s.n}><span className="m-num">{s.n}</span><div><h3>{s.t}</h3><p>{s.d}</p></div></li>)}</ol>
        </div>
        <ImpactPreview />
      </section>

      <section className="m-section">
        <div className="glass m-solid">
          <div><p className="m-eyebrow">Available today</p><h2 className="m-h2" style={{ marginBottom: 0 }}>ready to explore</h2></div>
          <ul className="m-list">{solid.map((x) => <li key={x}>{x}</li>)}</ul>
        </div>
        <div className="m-actions center"><Link to="/signup" className="m-pill big">Create your workspace</Link></div>
        <p className="m-note">Engineering intelligence is still being planned. Everything marked Available now works today.</p>
      </section>
    </>
  );
}
