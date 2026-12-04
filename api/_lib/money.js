// BLOOM stores every amount as "cents": the currency's major unit times 100, whatever the currency (so ¥500 is 50000).
// The pages divide by 100 and let Intl format the rest.

const ZERO_DECIMAL = new Set(["bif", "clp", "djf", "gnf", "jpy", "kmf", "krw", "mga", "pyg", "rwf", "vnd", "vuv", "xaf", "xof", "xpf"]);
const THREE_DECIMAL = new Set(["bhd", "jod", "kwd", "omr", "tnd"]);

/** Stripe amounts are in the currency's smallest unit (¥500 is 500, 1.000 KWD is 1000). */
export function minorToCents(amount, currency) {
  const n = Number(amount);
  if (!Number.isFinite(n)) return 0;
  const c = String(currency ?? "").toLowerCase();
  if (ZERO_DECIMAL.has(c)) return Math.round(n * 100);
  if (THREE_DECIMAL.has(c)) return Math.round(n / 10);
  return Math.round(n);
}

/** Shopify and banks send decimal strings in the major unit ("19.99"). */
export function decimalToCents(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}

export const lower = (s) => (typeof s === "string" ? s.toLowerCase() : s);
