/** Pages that are on the roadmap but have nothing real behind them yet. They say so instead of showing made-up numbers. */
export type Plan = { title: string; lead: string; needs: string; points: string[] };

export const PLANS = {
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
