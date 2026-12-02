// GET /api/news?section=top|business|technology|developers
//
// Reads each publisher's public RSS/Atom feed on the server (browsers can't, because the feeds don't
// allow cross-origin requests), merges them and returns one JSON list, newest first:
//   { section, label, updatedAt, items: [{ id, title, url, summary, publishedAt, provider }],
//     providers: [{ id, name, ok, count }] }
// Responses are cached at the edge for 5 minutes, so the publishers are asked at most that often.

import { createHash } from "node:crypto";
import { PROVIDERS, SECTIONS } from "./_providers.js";
import { parseFeed } from "./_feed.js";

const UA = "Mozilla/5.0 (compatible; BloomNewsReader/1.0; RSS reader)";
const ACCEPT = "application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.8, */*;q=0.5";
const TIMEOUT_MS = 6500; // Vercel's default limit is 10s and every feed is fetched at the same time
const MAX_BYTES = 4_000_000;
const PER_PROVIDER = 8; // so no single publisher fills the page
const TOTAL = 48;
const MAX_AGE_MS = 14 * 24 * 3600 * 1000;

/**
 * One feed -> parsed entries. Throws on a network error, a timeout or a non-2xx answer.
 * @param {{ provider: string, url: string }} feed
 * @param {{ fetchImpl?: typeof fetch, timeoutMs?: number }} [opts]
 */
export async function loadFeed(feed, { fetchImpl = fetch, timeoutMs = TIMEOUT_MS } = {}) {
  const res = await fetchImpl(feed.url, {
    headers: { "user-agent": UA, accept: ACCEPT, "accept-language": "en" },
    redirect: "follow",
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const text = await res.text();
  return parseFeed(text.length > MAX_BYTES ? text.slice(0, MAX_BYTES) : text);
}

function sameArticle(url) {
  try {
    const u = new URL(url);
    return u.host.toLowerCase() + u.pathname.replace(/\/+$/, "") + u.search;
  } catch {
    return url;
  }
}

/**
 * Fetch every feed in a section and merge them. Returns null for an unknown section.
 * @param {string} id
 * @param {{ fetchImpl?: typeof fetch, timeoutMs?: number, now?: number }} [opts]
 */
export async function buildNews(id, { fetchImpl, timeoutMs, now = Date.now() } = {}) {
  if (!Object.hasOwn(SECTIONS, id)) return null;
  const section = SECTIONS[id];
  const results = await Promise.allSettled(section.feeds.map((f) => loadFeed(f, { fetchImpl, timeoutMs })));

  const providers = new Map();
  const seen = new Set();
  const items = [];
  results.forEach((r, i) => {
    const feed = section.feeds[i];
    const entry = providers.get(feed.provider) ?? { id: feed.provider, name: PROVIDERS[feed.provider] ?? feed.provider, ok: false, count: 0 };
    providers.set(feed.provider, entry);
    if (r.status !== "fulfilled") return;
    entry.ok = true;
    const fresh = r.value
      .map((it) => ({ ...it, publishedAt: Math.min(it.publishedAt, now) })) // a date in the future means a wrong clock or time zone
      .filter((it) => now - it.publishedAt <= MAX_AGE_MS)
      .sort((a, b) => b.publishedAt - a.publishedAt);
    for (const it of fresh) {
      const key = sameArticle(it.url);
      if (seen.has(key) || entry.count >= PER_PROVIDER) continue;
      seen.add(key);
      entry.count += 1;
      items.push({
        id: createHash("sha1").update(it.url).digest("hex").slice(0, 12),
        title: it.title,
        url: it.url,
        summary: it.summary,
        publishedAt: new Date(it.publishedAt).toISOString(),
        provider: feed.provider,
      });
    }
  });

  items.sort((a, b) => (a.publishedAt < b.publishedAt ? 1 : a.publishedAt > b.publishedAt ? -1 : 0));
  return {
    section: id,
    label: section.label,
    updatedAt: new Date(now).toISOString(),
    items: items.slice(0, TOTAL),
    providers: [...providers.values()],
  };
}

function send(res, status, body, cache) {
  res.statusCode = status;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("cache-control", cache);
  res.setHeader("x-content-type-options", "nosniff");
  res.end(JSON.stringify(body));
}

export default async function handler(req, res) {
  if (req.method && req.method !== "GET" && req.method !== "HEAD") {
    res.setHeader("allow", "GET, HEAD");
    return send(res, 405, { error: "Use GET." }, "no-store");
  }
  const section = new URL(req.url ?? "/", "http://localhost").searchParams.get("section") ?? "top";
  try {
    const body = await buildNews(section);
    if (!body) return send(res, 404, { error: "Unknown news section." }, "no-store");
    if (body.providers.every((p) => !p.ok)) {
      return send(res, 502, { ...body, error: "None of the news sources answered. Try again in a minute." }, "no-store");
    }
    return send(res, 200, body, "public, s-maxage=300, stale-while-revalidate=900");
  } catch {
    return send(res, 500, { error: "The news service hit an unexpected problem." }, "no-store");
  }
}
