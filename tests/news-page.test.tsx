import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NewsPage } from "../src/features/news/NewsPage";
import { parseNewsFeed } from "../src/features/news/api";
import { sectionForPath } from "../src/layout/nav";

const ago = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
const feed = {
  section: "top", label: "Top stories", updatedAt: new Date().toISOString(),
  items: [
    { id: "a", title: "First headline", url: "https://cbs.test/first", summary: "A short teaser.", publishedAt: ago(3), provider: "cbs" },
    { id: "b", title: "Second headline", url: "https://sky.test/second", summary: "", publishedAt: ago(30), provider: "sky" },
  ],
  providers: [
    { id: "cbs", name: "CBS News", ok: true, count: 1 },
    { id: "sky", name: "Sky News", ok: true, count: 1 },
    { id: "nbc", name: "NBC News", ok: false, count: 0 },
  ],
};
const reply = (body: unknown, ok = true, type = "application/json") =>
  vi.fn(async () => ({ ok, status: ok ? 200 : 502, headers: { get: () => type }, json: async () => body }));
function show(fetchMock: ReturnType<typeof reply>) {
  vi.stubGlobal("fetch", fetchMock);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><NewsPage section="top" /></QueryClientProvider>);
}
afterEach(() => vi.unstubAllGlobals());

describe("News page", () => {
  it("shows each article with its publisher, when it was posted, and a safe link to the original", async () => {
    show(reply(feed));
    const link = await screen.findByRole("link", { name: /First headline/ });
    expect(link).toHaveAttribute("href", "https://cbs.test/first");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link.getAttribute("rel")).toContain("noopener");
    const card = link.closest("article")!;
    expect(within(card).getByText("CBS News")).toBeInTheDocument();
    expect(within(card).getByText("A short teaser.")).toBeInTheDocument();
    const time = card.querySelector("time")!;
    expect(time).toHaveTextContent("3h ago");
    expect(time.getAttribute("datetime")).toBe(feed.items[0].publishedAt);
    expect(card.querySelector(".plogo svg path")).not.toBeNull(); // a real brand mark, not a placeholder letter
  });

  it("filters by publisher, and says which publisher could not be reached", async () => {
    const u = userEvent.setup();
    show(reply(feed));
    await screen.findByRole("link", { name: /First headline/ });
    expect(screen.getByText(/Couldn't reach NBC News/)).toBeInTheDocument();
    await u.click(screen.getByRole("button", { name: /Sky News/ }));
    expect(screen.queryByRole("link", { name: /First headline/ })).toBeNull();
    expect(screen.getByRole("link", { name: /Second headline/ })).toBeInTheDocument();
    await u.click(screen.getByRole("button", { name: /^All/ }));
    expect(screen.getByRole("link", { name: /First headline/ })).toBeInTheDocument();
  });

  it("explains itself when there is no news service (the app's own page comes back instead of JSON)", async () => {
    show(reply("<html></html>", true, "text/html"));
    expect(await screen.findByText(/isn't available here/)).toBeInTheDocument();
  });

  it("shows the service's own message when it fails", async () => {
    show(reply({ error: "None of the news sources answered. Try again in a minute." }, false));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("None of the news sources answered"));
  });
});

describe("what the browser accepts from the news service", () => {
  it("drops articles it cannot show safely", () => {
    const ok = { id: "1", title: "Fine", url: "https://x.test/a", summary: "s", publishedAt: ago(1), provider: "cbs" };
    const out = parseNewsFeed({
      items: [ok, { ...ok, id: "2", url: "javascript:alert(1)" }, { ...ok, id: "3", title: "  " }, { ...ok, id: "4", publishedAt: "yesterday-ish" }, null, 7, { ...ok, id: "5", url: "data:text/html,x" }],
      providers: [{ id: "cbs", name: "CBS News", ok: true, count: 1 }, { nope: true }],
    });
    expect(out.items.map((i) => i.id)).toEqual(["1"]);
    expect(out.providers).toHaveLength(1);
  });
  it("rejects a payload that is not an object", () => {
    expect(() => parseNewsFeed("nope")).toThrow();
    expect(() => parseNewsFeed(null)).toThrow();
  });
});

describe("sidebar sections", () => {
  it("knows which part of the sidebar a page belongs to", () => {
    expect(sectionForPath("/w1/revenue", "/w1")).toBe("business");
    expect(sectionForPath("/w1/integrations", "/w1")).toBe("business");
    expect(sectionForPath("/w1/news", "/w1")).toBe("news");
    expect(sectionForPath("/w1/news/business", "/w1")).toBe("news");
    expect(sectionForPath("/w1/development/delivery", "/w1")).toBe("development");
    expect(sectionForPath("/w1/ads/spend/", "/w1")).toBe("ads");
    expect(sectionForPath("/w1/somewhere-else", "/w1")).toBeUndefined();
  });
});
