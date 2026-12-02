/** Pages that are on the roadmap but have nothing real behind them yet. They say so instead of showing made-up numbers. */
export type Plan = { title: string; lead: string; needs: string; points: string[] };

export const PLANS = {
  deployments: {
    title: "deployment timeline",
    lead: "Every deploy from your GitHub Actions workflows on one timeline, with who shipped it, when, and whether it passed.",
    needs: "the GitHub connection",
    points: ["Each deploy with who shipped it and when", "Whether it passed or failed", "One timeline you can scan instead of digging through build logs"],
  },
  "deploys-revenue": {
    title: "deploys beside revenue",
    lead: "See each release marked on your revenue and customer charts, so “what changed?” has an answer you can point at.",
    needs: "the GitHub connection, plus your payments data",
    points: ["Release markers on the revenue charts", "The same markers on the customer charts", "Periods before and after a release, side by side"],
  },
  delivery: {
    title: "delivery rhythm",
    lead: "How often you ship and how long changes take to land, calculated from the deploys BLOOM records.",
    needs: "the GitHub connection",
    points: ["How often you ship", "How long changes take to land", "Both worked out from the deploys BLOOM records, not typed in"],
  },
  campaigns: {
    title: "ad campaigns",
    lead: "How your ad campaigns are doing, in one place.",
    needs: "connections to your ad accounts",
    points: ["Spend, clicks and results for each campaign", "Campaigns side by side", "Filter by platform and date range"],
  },
  spend: {
    title: "spend & returns",
    lead: "Ad spend set against the revenue it brought in.",
    needs: "connections to your ad accounts, plus your payments data",
    points: ["Spend and revenue on the same timeline", "What each campaign returned for what it cost", "The cost of winning a new customer"],
  },
  audiences: {
    title: "audiences",
    lead: "Which customers your ads bring in, and how they behave once they've arrived.",
    needs: "connections to your ad accounts, plus your customer data",
    points: ["Customers grouped by the campaign that brought them in", "How long each group stays", "What each group is worth"],
  },
} satisfies Record<string, Plan>;

export type PlanId = keyof typeof PLANS;
