/** All dates are UTC YYYY-MM-DD, matching the backend. */
export type Preset = "7d" | "30d" | "90d" | "mtd" | "lastmonth" | "ytd" | "12m" | "custom";
export const PRESETS: { id: Preset; label: string }[] = [
  { id: "7d", label: "7 days" },
  { id: "30d", label: "30 days" },
  { id: "90d", label: "90 days" },
  { id: "mtd", label: "This month" },
  { id: "lastmonth", label: "Last month" },
  { id: "ytd", label: "Year to date" },
  { id: "12m", label: "12 months" },
];

export const isDay = (s: string | null | undefined): s is string => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));
const iso = (d: Date) => d.toISOString().slice(0, 10);
const utc = (y: number, m: number, d: number) => new Date(Date.UTC(y, m, d));
const addDays = (d: Date, n: number) => utc(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + n);

export function resolveRange(preset: Preset, now: Date = new Date()): { from: string; to: string } {
  const today = utc(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const y = today.getUTCFullYear(), m = today.getUTCMonth();
  switch (preset) {
    case "7d": return { from: iso(addDays(today, -6)), to: iso(today) };
    case "90d": return { from: iso(addDays(today, -89)), to: iso(today) };
    case "mtd": return { from: iso(utc(y, m, 1)), to: iso(today) };
    case "lastmonth": return { from: iso(utc(y, m - 1, 1)), to: iso(utc(y, m, 0)) };
    case "ytd": return { from: iso(utc(y, 0, 1)), to: iso(today) };
    case "12m": return { from: iso(utc(y, m - 11, 1)), to: iso(today) };
    case "30d":
    default: return { from: iso(addDays(today, -29)), to: iso(today) };
  }
}

export function daysIn(from: string, to: string): number {
  return Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1;
}

/** Sensible default bucket for a range, so charts stay readable. */
export function defaultInterval(from: string, to: string): "day" | "week" | "month" {
  const n = daysIn(from, to);
  return n <= 62 ? "day" : n <= 240 ? "week" : "month";
}
