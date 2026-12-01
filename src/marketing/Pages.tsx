import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "../auth/AuthProvider";

const GlassScene = lazy(() => import("./GlassScene"));

function Nav() {
  const { status } = useAuth();
  return (
    <header className="m-nav">
      <Link to="/" className="m-brand"><span className="brand-mark"><i /></span>ORBIT</Link>
      <nav>
        <Link to="/how-it-works" className="m-link">How it works</Link>
        <Link to="/about" className="m-link">About</Link>
        <Link to="/features" className="m-link">Features</Link>
        {status === "signed-in"
          ? <Link to="/" className="m-pill solid">Open dashboard</Link>
          : <><Link to="/signup" className="m-pill">Sign up</Link><Link to="/login" className="m-pill solid">Log in</Link></>}
      </nav>
    </header>
  );
}

function Foot() {
  return <footer className="m-foot"><span>© ORBIT</span><Link to="/how-it-works">How it works</Link><Link to="/about">About</Link><Link to="/features">Features</Link><Link to="/login">Log in</Link></footer>;
}

export function Landing() {
  return (
    <div className="m-page">
      <Nav />
      <section className="m-hero">
        <Suspense fallback={null}><GlassScene kind="ring" className="m-canvas" /></Suspense>
        <h1 className="m-title"><span>revenue</span><span>&amp; customers</span><span>in orbit</span></h1>
        <p className="m-sub">One calm place for the numbers that run your business, kept honest by design.</p>
        <a href="#next" className="m-pill read">Read more <b>↓</b></a>
      </section>
      <section id="next" className="m-section m-split">
        <div>
          <p className="m-eyebrow">The idea</p>
          <h2>how do we manage data?</h2>
          <p className="m-lead">Every payment, customer, refund and cost lands in one tidy structure, scoped to your workspace and protected by row-level security. You see the same numbers we do.</p>
          <div className="m-actions"><Link to="/how-it-works" className="m-pill solid">See how it works</Link><Link to="/signup" className="m-pill">Try sample data</Link></div>
        </div>
        <Suspense fallback={null}><GlassScene kind="pie" className="m-canvas-pie" /></Suspense>
      </section>
      <Foot />
    </div>
  );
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

export function HowItWorks() {
  return (
    <div className="m-page">
      <Nav />
      <section className="m-section m-split m-top">
        <div>
          <p className="m-eyebrow">How it works</p>
          <h1 className="m-h1">how we organise your data</h1>
          <p className="m-lead">Three steps from raw records to answers you can trust. The tiles on the right are a pie of your business, each slice rising and falling as the picture changes.</p>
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
        <div className="m-actions center"><Link to="/signup" className="m-pill solid big">Create your workspace</Link></div>
        <p className="m-note">Available in this version: revenue and customer analytics on sample data. Live payment connections and deployment tracking are on the way.</p>
      </section>
      <Foot />
    </div>
  );
}

const now = [
  "Workspaces with owner, admin and viewer roles",
  "Revenue: net revenue, MRR, ARR, expenses, profit and average revenue per customer",
  "Customers: who they are, what they pay and how they stay",
  "Charts you can switch, regroup and save",
  "Labelled sample companies to explore safely",
];
const next = [
  "Connecting Stripe through secure server functions, so real payments flow in",
  "Deployment tracking, so engineering activity sits beside revenue",
  "More sources and more ways to slice the numbers",
];

export function About() {
  return (
    <div className="m-page">
      <Nav />
      <section className="m-section m-split m-top m-discs">
        <Suspense fallback={null}><GlassScene kind="discs" className="m-canvas-tall" /></Suspense>
        <div>
          <p className="m-eyebrow">About ORBIT</p>
          <h1 className="m-h1">one place for the whole business</h1>
          <p className="m-lead">Founders and small teams keep their money in one tool, their customers in another and their shipping somewhere else. ORBIT puts revenue, customer and engineering intelligence side by side, so the story of the business reads as one story.</p>
          <p className="m-lead">It is built around a simple promise: show what is true, say what is missing, and never invent a number to fill a gap.</p>
          <div className="m-actions"><Link to="/features" className="m-pill solid">See the features</Link><Link to="/signup" className="m-pill">Start free</Link></div>
        </div>
      </section>
      <section className="m-section">
        <div className="m-grid2">
          <article className="glass"><span className="m-num">AVAILABLE NOW</span><ul className="m-list">{now.map((x) => <li key={x}>{x}</li>)}</ul></article>
          <article className="glass"><span className="m-num">COMING NEXT</span><ul className="m-list">{next.map((x) => <li key={x}>{x}</li>)}</ul></article>
        </div>
      </section>
      <Foot />
    </div>
  );
}

const offers = [
  { t: "Revenue", d: "Net revenue, MRR, ARR, expenses and profit, compared with the previous period and broken down by product, source or type." },
  { t: "Customers", d: "Every customer, what they have paid and how long they stay, with retention laid out cohort by cohort." },
  { t: "Charts you shape", d: "Switch the chart type, grouping and range. ORBIT remembers your layout on your device." },
  { t: "Workspaces & security", d: "A sealed workspace per business, with owner, admin and viewer roles and row-level security on every table." },
  { t: "Sample company", d: "Explore a clearly labelled sample business with 14 months of history before you connect anything real." },
];

export function Features() {
  const [active, setActive] = useState(0);
  const timer = useRef<number>(0);
  const pick = (i: number, delay = 90) => { window.clearTimeout(timer.current); timer.current = window.setTimeout(() => setActive(i), delay); };
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return (
    <div className="m-page">
      <Nav />
      <section className="m-section m-offer">
        <h1 className="m-offer-title">What ORBIT <b>offers</b></h1>
        <p className="m-offer-lead">Revenue, customer and engineering intelligence in one calm place, built so every number can be traced back to a record you can open.</p>
        <h2 className="m-offer-sub">Explore our solutions</h2>
        <div className="m-tiles">
          {offers.map((o, i) => (
            <article key={o.t} className={`m-tile${i === active ? " on" : ""}`} tabIndex={0}
              onMouseEnter={() => pick(i)} onFocus={() => pick(i, 0)} onClick={() => pick(i, 0)}>
              {i === active && <div className="m-tile-model"><Suspense fallback={null}><GlassScene kind="knot" /></Suspense></div>}
              <span className="m-plus" aria-hidden="true">+</span>
              <div className="m-tile-body"><h3>{o.t}</h3><p>{o.d}</p></div>
            </article>
          ))}
        </div>
        <div className="m-actions center"><Link to="/signup" className="m-pill big">Create your workspace</Link></div>
      </section>
      <Foot />
    </div>
  );
}
