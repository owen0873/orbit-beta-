// Where the News pages get their articles.
//
// Every address below is the publisher's own public RSS/Atom feed. Only the headline, a short teaser
// and a link back to the original article are shown; the article itself is always read on the publisher's site.
// Please keep to each publisher's terms for their feeds (several allow personal, non-commercial use only).
//
// To add a source:  1) give it an id and a display name in PROVIDERS
//                   2) add { provider: "<id>", url: "<feed address>" } to one or more sections below
//                   3) give it a logo in src/features/news/providers.ts (it falls back to a letter until you do)

/** id -> name shown next to each article. */
export const PROVIDERS = {
  cbs: "CBS News",
  nbc: "NBC News",
  sky: "Sky News",
  techcrunch: "TechCrunch",
  hackernews: "Hacker News",
  github: "GitHub Blog",
  vercel: "Vercel Changelog",
  stackoverflow: "Stack Overflow Blog",
  cloudflare: "Cloudflare Blog",
  infoq: "InfoQ",
};

/** Sidebar order is set in the app (src/features/news/sections.ts); the keys must match. */
export const SECTIONS = {
  top: {
    label: "Top stories",
    feeds: [
      { provider: "cbs", url: "https://www.cbsnews.com/latest/rss/main" },
      { provider: "nbc", url: "https://feeds.nbcnews.com/nbcnews/public/news" },
      { provider: "sky", url: "https://feeds.skynews.com/feeds/rss/home.xml" },
    ],
  },
  business: {
    label: "Business",
    feeds: [
      { provider: "cbs", url: "https://www.cbsnews.com/latest/rss/moneywatch" },
      { provider: "nbc", url: "https://feeds.nbcnews.com/nbcnews/public/business" },
      { provider: "sky", url: "https://feeds.skynews.com/feeds/rss/business.xml" },
    ],
  },
  technology: {
    label: "Technology",
    feeds: [
      { provider: "techcrunch", url: "https://techcrunch.com/feed/" },
      { provider: "hackernews", url: "https://news.ycombinator.com/rss" },
      { provider: "cbs", url: "https://www.cbsnews.com/latest/rss/technology" },
      { provider: "nbc", url: "https://feeds.nbcnews.com/nbcnews/public/tech" },
      { provider: "sky", url: "https://feeds.skynews.com/feeds/rss/technology.xml" },
    ],
  },
  developers: {
    label: "Developers",
    feeds: [
      { provider: "github", url: "https://github.blog/feed/" },
      { provider: "vercel", url: "https://vercel.com/atom" },
      { provider: "stackoverflow", url: "https://stackoverflow.blog/feed/" },
      { provider: "cloudflare", url: "https://blog.cloudflare.com/rss/" },
      { provider: "infoq", url: "https://feed.infoq.com/" },
    ],
  },
};
