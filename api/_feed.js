// A small RSS 2.0 / RSS 1.0 / Atom reader with no dependencies.
// Pure functions only (no network), so the whole file can be unit-tested.
// Files in api/ that start with an underscore are helpers, not endpoints.

const NAMED = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
  ndash: "–", mdash: "—", hellip: "…", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”",
  bull: "•", middot: "·", copy: "©", reg: "®", trade: "™", laquo: "«", raquo: "»",
};

/** Decode &amp; style and &#8217; / &#x2019; style entities. Unknown entities are left alone. */
export function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z][a-z0-9]*);/gi, (whole, e) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      const ok = Number.isInteger(code) && code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff);
      return ok ? String.fromCodePoint(code) : whole;
    }
    const named = NAMED[e.toLowerCase()];
    return named === undefined ? whole : named;
  });
}

/** Remove markup. Only things that look like tags are removed, so "a < b" survives. */
export function stripTags(html) {
  return html
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<\/?(p|br|div|li|ul|ol|h[1-6]|blockquote|tr)\b[^>]*>/gi, " ")
    .replace(/<\/?[a-z!][^>]*>/gi, "");
}

/** Raw feed text (maybe CDATA, maybe entity-encoded HTML) to a single line of plain text. */
export function toText(raw) {
  if (!raw) return "";
  let s = raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
  s = decodeEntities(s); // turns &lt;p&gt; back into <p>
  s = stripTags(s);
  s = decodeEntities(s); // for text that was encoded twice
  return s.replace(/\s+/g, " ").trim();
}

const TRACKING = new Set(["fbclid", "gclid", "mc_cid", "mc_eid", "traffic_source", "ref_src", "igshid"]);

/** Only http(s) links are kept, with analytics parameters removed. Returns "" when the link is unusable. */
export function cleanUrl(raw) {
  if (!raw) return "";
  let u;
  try { u = new URL(toText(raw)); } catch { return ""; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return "";
  let changed = false;
  for (const k of [...u.searchParams.keys()]) {
    if (/^utm_/i.test(k) || TRACKING.has(k.toLowerCase())) { u.searchParams.delete(k); changed = true; }
  }
  if (u.hash) { u.hash = ""; changed = true; }
  return changed ? u.toString() : u.href;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function tagText(block, name) {
  const m = new RegExp(`<${escapeRe(name)}(?:\\s[^>]*)?>([\\s\\S]*?)</${escapeRe(name)}>`, "i").exec(block);
  return m ? m[1] : "";
}
function attr(attrs, name) {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, "i").exec(attrs);
  return m ? decodeEntities(m[2] ?? m[3] ?? "") : "";
}

/** RSS puts the address in the tag's text, Atom in its href attribute. */
function linkOf(block) {
  let text = "";
  for (const m of block.matchAll(/<link\b([^>]*?)(?:\/>|>([\s\S]*?)<\/link>)/gi)) {
    const href = attr(m[1] ?? "", "href");
    const rel = (attr(m[1] ?? "", "rel") || "alternate").toLowerCase();
    if (href) { if (rel === "alternate") return href; }
    else if (!text) text = m[2] ?? "";
  }
  if (text.trim()) return text;
  const guid = /<guid\b[^>]*>([\s\S]*?)<\/guid>/i.exec(block);
  return guid && /^\s*(<!\[CDATA\[)?\s*https?:\/\//i.test(guid[1]) ? guid[1] : "";
}

function dateOf(block) {
  for (const name of ["pubDate", "published", "dc:date", "updated", "date"]) {
    const t = toText(tagText(block, name));
    if (!t) continue;
    const ms = Date.parse(t);
    if (Number.isFinite(ms)) return ms;
  }
  return null;
}

const SUMMARY_MAX = 220;
/** A short plain-text teaser from the feed's own description. Empty when there isn't a useful one. */
export function summarise(block, title) {
  for (const name of ["description", "summary", "content:encoded", "content"]) {
    let t = toText(tagText(block, name));
    if (!t) continue;
    t = t
      .replace(/\s*The (?:post|article) .{0,200}? appeared first on .{0,120}$/i, "")
      .replace(/\s*(?:\[(?:…|\.\.\.)\]|(?:Continue reading|Read more)[^.]{0,60})$/i, "")
      .trim();
    if (t.length < 25 || t.toLowerCase() === title.toLowerCase() || t.toLowerCase().startsWith(title.toLowerCase() + " ")) continue;
    if (t.length <= SUMMARY_MAX) return t;
    const cut = t.slice(0, SUMMARY_MAX);
    const at = cut.lastIndexOf(" ");
    return (at > 120 ? cut.slice(0, at) : cut).replace(/[\s,;:.–-]+$/, "") + "…";
  }
  return "";
}

/**
 * Entries from an RSS or Atom document: { title, url, summary, publishedAt (ms) }.
 * Entries without a title, a usable link or a readable date are skipped.
 */
export function parseFeed(xml) {
  const out = [];
  if (typeof xml !== "string") return out;
  for (const m of xml.matchAll(/<(item|entry)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/gi)) {
    const block = m[2];
    const title = toText(tagText(block, "title"));
    const url = cleanUrl(linkOf(block));
    const publishedAt = dateOf(block);
    if (!title || !url || publishedAt == null) continue;
    out.push({ title, url, summary: summarise(block, title), publishedAt });
  }
  return out;
}
