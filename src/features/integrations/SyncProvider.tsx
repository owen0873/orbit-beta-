import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ApiError } from "../../api/client";
import { invalidateData } from "../../api/hooks";
import { errorReason, refreshWorkspace, type SyncResult } from "../../api/server";

interface SyncState {
  /** Checks every connection and imports what is due, carrying on with a big first import in steps. Safe to call at any time. */
  kick(): void;
  running: boolean;
  /** false once the BLOOM server turned out not to be there (a static host) or not to be set up; null until the first answer */
  available: boolean | null;
}
const Ctx = createContext<SyncState>({ kick() {}, running: false, available: null });
export const useSync = () => useContext(Ctx);

const MAX_STEPS = 40;
const RECHECK_MS = 10 * 60_000; // while the page is open and visible
const FOCUS_GAP_MS = 2 * 60_000; // coming back to the tab re-checks, but not more often than this
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** How long to wait before asking again, or null when there is nothing left to wait for. */
export function nextDelay(results: SyncResult[]): number | null {
  const waits: number[] = [];
  for (const r of results) {
    if (r.needs_reconnect) continue;
    if (r.rate_limited || r.skipped === "rate_limited") {
      if (r.retry_in && r.retry_in <= 90) waits.push(r.retry_in * 1000 + 500); // the provider asked for a pause: take it, then carry on
      continue;
    }
    if (r.ok === false) continue; // a failure is reported on the Integrations page; hammering won't fix it
    if (r.ran && r.done === false) waits.push(1000); // part-way through a big import
  }
  return waits.length ? Math.max(...waits) : null;
}

/**
 * Keeps connected accounts up to date while BLOOM is open: when a workspace opens, when the tab comes back into view,
 * and every few minutes. The server decides what is actually due (and never asks a provider more often than is polite),
 * so most checks do nothing. A first import that takes several steps carries on until it is done.
 */
export function SyncProvider({ ws, demo, children }: { ws: string; demo: boolean; children: ReactNode }) {
  const qc = useQueryClient();
  const [running, setRunning] = useState(false);
  const [available, setAvailable] = useState<boolean | null>(null);
  const current = useRef(ws);
  current.current = ws;
  const isDemo = useRef(demo); // nothing real to sync in a demo workspace
  isDemo.current = demo;
  const st = useRef({ busy: false, again: false, last: 0, alive: true, off: false });

  const run = useCallback(async () => {
    const s = st.current;
    if (s.off) return;
    if (s.busy) { s.again = true; return; } // a pass is under way: do another when it ends
    s.busy = true;
    setRunning(true);
    try {
      do {
        s.again = false;
        const target = current.current; // a different workspace opening ends this pass and starts another for it
        for (let step = 0; step < MAX_STEPS && s.alive && !s.off && !isDemo.current && current.current === target; step++) {
          let results: SyncResult[];
          try {
            results = (await refreshWorkspace(target)).results;
            setAvailable(true);
          } catch (e) {
            // No server here, or it isn't set up: stop asking. Anything else (a blip) is tried again at the next check.
            if (errorReason(e) === "no_server" || (e instanceof ApiError && e.status === 503)) { s.off = true; setAvailable(false); }
            break;
          }
          void qc.invalidateQueries({ queryKey: ["integrations", target] });
          if (results.some((r) => r.ran)) void invalidateData(qc);
          const wait = nextDelay(results);
          if (wait == null) break;
          await sleep(wait);
        }
        if (current.current !== target) s.again = true;
      } while (s.again && s.alive && !s.off && !isDemo.current);
    } finally {
      s.busy = false;
      s.last = Date.now();
      if (s.alive) setRunning(false);
    }
  }, [qc]);

  useEffect(() => {
    const s = st.current;
    s.alive = true;
    if (demo) return () => { s.alive = false; };
    void run();
    const visible = () => document.visibilityState === "visible";
    const onVisible = () => { if (visible() && Date.now() - s.last > FOCUS_GAP_MS) void run(); };
    document.addEventListener("visibilitychange", onVisible);
    const timer = setInterval(() => { if (visible()) void run(); }, RECHECK_MS);
    return () => { s.alive = false; document.removeEventListener("visibilitychange", onVisible); clearInterval(timer); };
  }, [ws, demo, run]);

  const value = useMemo(() => ({ kick: () => void run(), running, available }), [run, running, available]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
