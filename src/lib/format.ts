const DASH = "—";

export function minorDigits(currency: string): number {
  try {
    return new Intl.NumberFormat("en", { style: "currency", currency: currency.toUpperCase() }).resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    return 2;
  }
}

/** Money from minor units (cents). `compact` shortens big numbers for axes and tiles. */
export function money(minor: number | null | undefined, currency: string, opts: { compact?: boolean; whole?: boolean } = {}): string {
  if (minor == null) return DASH;
  const d = minorDigits(currency);
  const value = minor / 10 ** d;
  try {
    return new Intl.NumberFormat("en", {
      style: "currency",
      currency: currency.toUpperCase(),
      notation: opts.compact ? "compact" : "standard",
      maximumFractionDigits: opts.compact ? 1 : opts.whole ? 0 : d,
      minimumFractionDigits: opts.compact || opts.whole ? 0 : d,
    }).format(value);
  } catch {
    return `${value.toFixed(d)} ${currency.toUpperCase()}`;
  }
}

/** Parse a user-typed amount ("12.50") into minor units. Returns null when invalid. */
export function toMinor(input: string, currency: string): number | null {
  const s = input.trim().replace(/,/g, "");
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const d = minorDigits(currency);
  const [whole, frac = ""] = s.split(".");
  if (frac.length > d) return null;
  return Number(whole) * 10 ** d + Number(frac.padEnd(d, "0") || 0);
}

export const percent = (v: number | null | undefined, digits = 1) => (v == null ? DASH : `${v.toFixed(digits)}%`);
export const signedPercent = (v: number | null | undefined, digits = 1) =>
  v == null ? DASH : `${v > 0 ? "+" : ""}${v.toFixed(digits)}%`;
export const int = (v: number | null | undefined) => (v == null ? DASH : new Intl.NumberFormat("en").format(v));
export const compactInt = (v: number) => new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(v);

const parse = (iso: string) => (/^\d{4}-\d{2}-\d{2}$/.test(iso) ? new Date(`${iso}T00:00:00Z`) : new Date(iso));
export const dateShort = (iso: string | null | undefined) =>
  iso ? parse(iso).toLocaleDateString("en", { month: "short", day: "numeric", timeZone: "UTC" }) : DASH;
export const dateLong = (iso: string | null | undefined) =>
  iso ? parse(iso).toLocaleDateString("en", { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" }) : DASH;
export const monthLabel = (iso: string) => parse(iso).toLocaleDateString("en", { month: "short", year: "2-digit", timeZone: "UTC" });
export const dateTime = (iso: string | null | undefined) =>
  iso
    ? parse(iso).toLocaleString("en", { month: "short", day: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC" }) + " UTC"
    : DASH;

/** "Dec 3, 10:49 PM" for table rows (UTC; the page says so). The year is added only when it isn't the current one. */
export function dateTimeShort(iso: string | null | undefined, now: number = Date.now()): string {
  if (!iso) return DASH;
  const d = parse(iso);
  const sameYear = d.getUTCFullYear() === new Date(now).getUTCFullYear();
  return d.toLocaleString("en", { month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }), hour: "numeric", minute: "2-digit", timeZone: "UTC" });
}

export function timeAgo(iso: string | null | undefined, now: number = Date.now()): string {
  if (!iso) return "never";
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 86400 * 60) return `${Math.floor(s / 86400)}d ago`;
  return dateLong(iso);
}

export const titleCase = (s: string) => s.replace(/[_-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

/** A length of time in plain words: 45s, 3m 12s, 1h 5m. */
export function duration(seconds: number | null | undefined): string {
  if (seconds == null) return DASH;
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return s % 60 ? `${m}m ${s % 60}s` : `${m}m`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
}

/** Hours as hours up to two days, then as days: 5.5 h, 3.2 days. */
export function hoursText(h: number | null | undefined): string {
  if (h == null) return DASH;
  return h < 48 ? `${h.toFixed(h < 10 ? 1 : 0)} h` : `${(h / 24).toFixed(1)} days`;
}

/** Only web links from the data are ever turned into links on the page. */
export const safeHref = (u: string | null | undefined): string | undefined => (u && /^https:\/\//i.test(u) ? u : undefined);
