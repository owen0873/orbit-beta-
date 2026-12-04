export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const iso = (ms) => new Date(ms).toISOString();
export const isoFromUnix = (sec) => (sec == null ? null : new Date(sec * 1000).toISOString());
export const clip = (s, n) => (typeof s === "string" ? (s.length > n ? s.slice(0, n - 1) + "…" : s) : s ?? null);
export const dayString = (ms) => new Date(ms).toISOString().slice(0, 10);

/** Counts down a time budget so a sync can stop cleanly before the serverless function is cut off. */
export function makeBudget(ms, now = Date.now) {
  const end = now() + ms;
  return {
    left: () => end - now(),
    /** true when fewer than `marginMs` remain (leave room for the page you are about to fetch) */
    expired: (marginMs = 0) => end - now() <= marginMs,
  };
}

/** Add the numbers in `b` to the numbers in `a` (progress counters across several calls). */
export function addStats(a, b) {
  const out = { ...a };
  for (const [k, v] of Object.entries(b ?? {})) if (typeof v === "number") out[k] = (out[k] ?? 0) + v;
  return out;
}

export function chunk(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}
