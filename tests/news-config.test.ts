import { describe, expect, it } from "vitest";
import { PROVIDERS, SECTIONS } from "../api/_providers.js";
import { MARKS } from "../src/features/news/marks";
import { NEWS_SECTIONS } from "../src/features/news/sections";
import { NAV } from "../src/layout/nav";
import { PLANS } from "../src/features/planned/plans";

// The server (api/) and the app (src/) are configured separately; these keep them agreeing.
describe("news configuration", () => {
  it("the app asks for exactly the sections the server offers", () => {
    expect(NEWS_SECTIONS.map((s) => s.id).sort()).toEqual(Object.keys(SECTIONS).sort());
  });

  it("every publisher has a name and a real brand mark, and every feed is an https address", () => {
    const used = new Set<string>();
    for (const [id, section] of Object.entries(SECTIONS) as [string, { feeds: { provider: string; url: string }[] }][]) {
      const urls = section.feeds.map((f) => f.url);
      expect(new Set(urls).size, `duplicate feed in ${id}`).toBe(urls.length);
      for (const f of section.feeds) {
        expect(f.url, `${id}/${f.provider}`).toMatch(/^https:\/\//);
        used.add(f.provider);
      }
    }
    for (const id of used) {
      expect(PROVIDERS[id as keyof typeof PROVIDERS], `name for ${id}`).toBeTruthy();
      expect(MARKS[id]?.path, `logo for ${id}`).toBeTruthy();
      expect(MARKS[id].vb.split(" ")).toHaveLength(4);
    }
  });

  it("the sidebar has the four parts, each with subsections, and no page is listed twice", () => {
    expect(NAV.map((s) => s.label)).toEqual(["Business", "Development", "News", "Ads"]);
    for (const s of NAV) expect(s.items.length, s.label).toBeGreaterThan(1);
    const paths = NAV.flatMap((s) => s.items.map((i) => i.to));
    expect(new Set(paths).size).toBe(paths.length);
  });

  it("every planned page in the sidebar has its description", () => {
    for (const s of NAV) for (const i of s.items.filter((x) => x.soon)) {
      expect(PLANS, i.to).toHaveProperty(i.to.split("/")[1]);
    }
  });
});
