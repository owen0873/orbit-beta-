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
