import { useQuery } from "@tanstack/react-query";
import type { NewsSectionId } from "./sections";

/** Shapes returned by GET /api/news (see api/news.js). */
export type NewsItem = { id: string; title: string; url: string; summary: string; publishedAt: string; provider: string };
export type NewsProvider = { id: string; name: string; ok: boolean; count: number };
export type NewsFeed = { section: string; label: string; updatedAt: string; items: NewsItem[]; providers: NewsProvider[] };

const isStr = (v: unknown): v is string => typeof v === "string";
const isWebUrl = (v: string) => /^https?:\/\//i.test(v);

/** The browser only trusts what it can show: anything malformed, or with a link that isn't http(s), is dropped. */
export function parseNewsFeed(data: unknown): NewsFeed {
  if (!data || typeof data !== "object") throw new Error("The news service sent something unexpected.");
  const d = data as Record<string, unknown>;
  const items: NewsItem[] = [];
  for (const raw of Array.isArray(d.items) ? d.items : []) {
    const r = (raw ?? {}) as Record<string, unknown>;
    if (!isStr(r.id) || !isStr(r.title) || !r.title.trim() || !isStr(r.url) || !isWebUrl(r.url) || !isStr(r.publishedAt) || Number.isNaN(Date.parse(r.publishedAt)) || !isStr(r.provider)) continue;
    items.push({ id: r.id, title: r.title, url: r.url, summary: isStr(r.summary) ? r.summary : "", publishedAt: r.publishedAt, provider: r.provider });
  }
  const providers: NewsProvider[] = [];
  for (const raw of Array.isArray(d.providers) ? d.providers : []) {
    const r = (raw ?? {}) as Record<string, unknown>;
    if (isStr(r.id) && isStr(r.name)) providers.push({ id: r.id, name: r.name, ok: r.ok === true, count: typeof r.count === "number" ? r.count : 0 });
  }
  return { section: isStr(d.section) ? d.section : "", label: isStr(d.label) ? d.label : "", updatedAt: isStr(d.updatedAt) ? d.updatedAt : new Date().toISOString(), items, providers };
}

export async function fetchNews(section: NewsSectionId, signal?: AbortSignal): Promise<NewsFeed> {
  let res: Response;
  try {
    res = await fetch(`/api/news?section=${encodeURIComponent(section)}`, { headers: { accept: "application/json" }, signal });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new Error("Couldn't reach the news service. Check your connection and try again.");
  }
  // When there is no /api/news (a plain static host) the app's own page comes back instead of JSON.
  if (!(res.headers.get("content-type") ?? "").includes("application/json")) {
    throw new Error("The news service isn't available here. It runs on the server, so it works on the deployed site and with npm run dev.");
  }
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const msg = body && typeof body === "object" && isStr((body as { error?: unknown }).error) ? (body as { error: string }).error : null;
    throw new Error(msg ?? `The news service answered with an error (${res.status}).`);
  }
  return parseNewsFeed(body);
}

/** Refreshed every five minutes, and when you come back to the tab. */
export const useNews = (section: NewsSectionId) =>
  useQuery({
    queryKey: ["news", section],
    queryFn: ({ signal }) => fetchNews(section, signal),
    staleTime: 4 * 60_000,
    refetchInterval: 5 * 60_000,
    refetchOnWindowFocus: true,
  });
