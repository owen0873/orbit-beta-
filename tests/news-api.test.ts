// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { cleanUrl, parseFeed, toText } from "../api/_feed.js";
import handler, { buildNews } from "../api/news.js";
import { SECTIONS } from "../api/_providers.js";

const NOW = Date.parse("2026-12-02T12:00:00Z");
const rssDate = (offsetMin: number) => new Date(NOW - offsetMin * 60_000).toUTCString();
const item = (title: string, link: string, minutesAgo: number, extra = "") =>
  `<item><title>${title}</title><link>${link}</link><pubDate>${rssDate(minutesAgo)}</pubDate>${extra}</item>`;
const rss = (...items: string[]) => `<?xml version="1.0"?><rss version="2.0"><channel><title>Feed</title><link>https://x.test</link>${items.join("")}</channel></rss>`;

describe("reading feeds", () => {
  it("reads titles, links and dates from RSS, and decodes CDATA and entities", () => {
    const xml = rss(
      `<item><title><![CDATA[Tom &amp; Jerry &#8211; the &apos;sequel&apos;]]></title><link>https://x.test/a?utm_source=rss&amp;id=7#top</link><pubDate>Tue, 01 Dec 2026 07:12:59 -0500</pubDate><description><![CDATA[<p>Hello <b>world</b>, this is a teaser long enough to be kept.</p> The post Tom appeared first on X Blog.]]></description></item>`,
    );
    expect(parseFeed(xml)).toEqual([
      { title: "Tom & Jerry – the 'sequel'", url: "https://x.test/a?id=7", summary: "Hello world, this is a teaser long enough to be kept.", publishedAt: Date.parse("2026-12-01T12:12:59Z") },
    ]);
  });

  it("reads Atom entries, using the alternate link and the updated date", () => {
    const xml = `<feed xmlns="http://www.w3.org/2005/Atom"><entry><title>Changelog one</title><link rel="self" href="https://x.test/self"/><link href="https://x.test/changelog/one"/><updated>2026-12-01T20:13:00.000Z</updated></entry></feed>`;
    const [e] = parseFeed(xml);
    expect(e).toMatchObject({ title: "Changelog one", url: "https://x.test/changelog/one", publishedAt: Date.parse("2026-12-01T20:13:00Z") });
  });

  it("skips entries it cannot show: no date, no title, or a link that is not http(s)", () => {
    const xml = rss(
      `<item><title>No date</title><link>https://x.test/1</link></item>`,
      `<item><title></title><link>https://x.test/2</link><pubDate>${rssDate(5)}</pubDate></item>`,
      item("Script link", "javascript:alert(1)", 5),
      item("Data link", "data:text/html,hi", 5),
      item("Fine", "https://x.test/ok", 5),
    );
    expect(parseFeed(xml).map((e: { title: string }) => e.title)).toEqual(["Fine"]);
  });

  it("falls back to a permalink guid when there is no link", () => {
    const xml = rss(`<item><title>Guid only</title><guid isPermaLink="true">https://x.test/g</guid><pubDate>${rssDate(5)}</pubDate></item>`);
    expect(parseFeed(xml)[0].url).toBe("https://x.test/g");
  });

  it("drops useless teasers and shortens long ones", () => {
    const long = "word ".repeat(120).trim();
    const xml = rss(
      item("HN style", "https://x.test/1", 5, `<description>&lt;a href="https://news.ycombinator.com/item?id=1"&gt;Comments&lt;/a&gt;</description>`),
      item("Same as title", "https://x.test/2", 5, `<description>Same as title</description>`),
      item("Long", "https://x.test/3", 5, `<description>${long}</description>`),
    );
    const [a, b, c] = parseFeed(xml);
    expect(a.summary).toBe("");
    expect(b.summary).toBe("");
    expect(c.summary.length).toBeLessThanOrEqual(221);
    expect(c.summary.endsWith("…")).toBe(true);
  });

  it("does not mangle text that merely contains < or &", () => {
    expect(toText("Revenue &lt; costs? 2 < 3 &amp; 4 > 1")).toBe("Revenue < costs? 2 < 3 & 4 > 1");
  });

  it("removes analytics parameters and fragments from links, and nothing else", () => {
    expect(cleanUrl("https://a.test/p?x=1&utm_medium=feed&fbclid=zz#c")).toBe("https://a.test/p?x=1");
    expect(cleanUrl("https://a.test/p?x=1")).toBe("https://a.test/p?x=1");
    expect(cleanUrl("ftp://a.test/p")).toBe("");
  });
});

type Feeds = Record<string, string | Error>;
function fakeFetch(feeds: Feeds) {
  return vi.fn(async (url: string) => {
    const v = feeds[url];
    if (v === undefined) return { ok: false, status: 404, text: async () => "" };
    if (v instanceof Error) throw v;
    return { ok: true, status: 200, text: async () => v };
  });
}
const [cbs, nbc, sky] = SECTIONS.top.feeds.map((f: { url: string }) => f.url);

describe("building a news section", () => {
  it("merges the publishers, newest first, with the provider on every article", async () => {
    const f = fakeFetch({
      [cbs]: rss(item("CBS old", "https://cbs.test/old", 300), item("CBS new", "https://cbs.test/new", 10)),
      [nbc]: rss(item("NBC mid", "https://nbc.test/mid", 60)),
      [sky]: rss(item("Sky newest", "https://sky.test/newest", 2)),
    });
    const out = await buildNews("top", { fetchImpl: f as never, now: NOW });
    expect(out!.items.map((i: { title: string }) => i.title)).toEqual(["Sky newest", "CBS new", "NBC mid", "CBS old"]);
    expect(out!.items.map((i: { provider: string }) => i.provider)).toEqual(["sky", "cbs", "nbc", "cbs"]);
    expect(out!.items[0]).toMatchObject({ url: "https://sky.test/newest", publishedAt: new Date(NOW - 2 * 60_000).toISOString() });
    expect(out!.providers.map((p: { id: string; ok: boolean; count: number }) => [p.id, p.ok, p.count])).toEqual([["cbs", true, 2], ["nbc", true, 1], ["sky", true, 1]]);
    expect(out!.updatedAt).toBe(new Date(NOW).toISOString());
  });

  it("keeps going when one publisher is down, and says which one", async () => {
    const f = fakeFetch({ [cbs]: new Error("timeout"), [nbc]: rss(item("NBC", "https://nbc.test/1", 5)) });
    const out = await buildNews("top", { fetchImpl: f as never, now: NOW });
    expect(out!.items).toHaveLength(1);
    expect(out!.providers.map((p: { id: string; ok: boolean }) => [p.id, p.ok])).toEqual([["cbs", false], ["nbc", true], ["sky", false]]);
  });

  it("drops duplicates, anything older than two weeks, and caps each publisher", async () => {
    const many = Array.from({ length: 20 }, (_, i) => item(`CBS ${i}`, `https://cbs.test/${i}`, i + 1));
    const f = fakeFetch({
      [cbs]: rss(...many, item("Ancient", "https://cbs.test/ancient", 60 * 24 * 30)),
      [nbc]: rss(item("Same story twice", "https://nbc.test/a/", 5), item("Same story twice", "https://nbc.test/a?utm_source=x", 6)),
    });
    const out = await buildNews("top", { fetchImpl: f as never, now: NOW });
    const byProvider = (id: string) => out!.items.filter((i: { provider: string }) => i.provider === id);
    expect(byProvider("cbs")).toHaveLength(8);
    expect(out!.items.some((i: { title: string }) => i.title === "Ancient")).toBe(false);
    expect(byProvider("nbc")).toHaveLength(1);
  });

  it("never shows an article from the future", async () => {
    const f = fakeFetch({ [cbs]: rss(item("Clock is wrong", "https://cbs.test/f", -120)) });
    const out = await buildNews("top", { fetchImpl: f as never, now: NOW });
    expect(out!.items[0].publishedAt).toBe(new Date(NOW).toISOString());
  });

  it("returns null for a section that does not exist", async () => {
    expect(await buildNews("sports", { fetchImpl: fakeFetch({}) as never, now: NOW })).toBeNull();
    expect(await buildNews("__proto__", { fetchImpl: fakeFetch({}) as never, now: NOW })).toBeNull();
  });
});

function call(url: string, method = "GET") {
  const res = { statusCode: 0, headers: {} as Record<string, string>, body: "", setHeader(k: string, v: string) { this.headers[k] = v; }, end(b: string) { this.body = b; } };
  return handler({ url, method } as never, res as never).then(() => res);
}

describe("GET /api/news", () => {
  it("answers with JSON the edge can cache", async () => {
    vi.stubGlobal("fetch", fakeFetch({ [cbs]: rss(item("Hi", "https://cbs.test/1", 5)) }));
    const res = await call("/api/news?section=top");
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("application/json");
    expect(res.headers["cache-control"]).toContain("s-maxage=300");
    expect(JSON.parse(res.body).items[0].title).toBe("Hi");
    vi.unstubAllGlobals();
  });

  it("is a 502 that is not cached when no publisher answers", async () => {
    vi.stubGlobal("fetch", fakeFetch({}));
    const res = await call("/api/news?section=business");
    expect(res.statusCode).toBe(502);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(JSON.parse(res.body).error).toMatch(/None of the news sources/);
    vi.unstubAllGlobals();
  });

  it("rejects unknown sections and other methods", async () => {
    expect((await call("/api/news?section=nope")).statusCode).toBe(404);
    expect((await call("/api/news?section=top", "POST")).statusCode).toBe(405);
  });
});
