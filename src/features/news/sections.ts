/** The News pages. `id` is what /api/news is asked for (api/_providers.js); `path` is relative to the workspace. */
export type NewsSectionId = "top" | "business" | "technology" | "developers";

export const NEWS_SECTIONS: { id: NewsSectionId; label: string; path: string; title: string; blurb: string }[] = [
  { id: "top", label: "Top stories", path: "news", title: "top stories", blurb: "The biggest stories of the moment" },
  { id: "business", label: "Business", path: "news/business", title: "business news", blurb: "Markets, companies and the economy" },
  { id: "technology", label: "Technology", path: "news/technology", title: "tech news", blurb: "What's happening in tech" },
  { id: "developers", label: "Developers", path: "news/developers", title: "developer news", blurb: "Releases and engineering posts from the tools you build with" },
];
