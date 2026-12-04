import { LOGOS, type Logo } from "../../marketing/logos";
import type { ProviderId } from "../../api/server";

export interface Tile { name: string; id?: ProviderId; blurb: string }

/** The five that work come first; the rest are shown honestly as planned. */
export const TILES: Tile[] = [
  { name: "Stripe", id: "stripe", blurb: "Revenue, payments, subscriptions and refunds." },
  { name: "Shopify", id: "shopify", blurb: "Orders, customers, products and sales." },
  { name: "GitHub", id: "github", blurb: "Deployments, commits, build failures and development activity." },
  { name: "YouTube", id: "youtube", blurb: "Channel revenue, subscribers and growth." },
  { name: "Barclays", id: "barclays", blurb: "Account balances and transactions." },
  { name: "Vinted", blurb: "Orders, sales and payouts from your Vinted shop." },
  { name: "Amazon", blurb: "Seller sales, fees and refunds." },
  { name: "TikTok", blurb: "TikTok Shop sales and creator earnings." },
  { name: "Visa", blurb: "Card payments and settlements." },
  { name: "GitLab", blurb: "Deployments and pipelines from GitLab CI." },
];

export const LABEL: Record<ProviderId, string> = { stripe: "Stripe", shopify: "Shopify", github: "GitHub", youtube: "YouTube", barclays: "Barclays" };
export const labelOf = (id: string | null | undefined) => (id && id in LABEL ? LABEL[id as ProviderId] : id ? id[0].toUpperCase() + id.slice(1) : "That account");
export const logoOf = (name: string): Logo | undefined => LOGOS.find((l) => l.name === name);

/** Where each connected account's data shows up, so a connection card can point there. */
export const WHERE: Record<ProviderId, { to: string; label: string }[]> = {
  stripe: [{ to: "revenue", label: "Revenue" }, { to: "customers", label: "Customers" }],
  shopify: [{ to: "store", label: "Store" }, { to: "revenue", label: "Revenue" }, { to: "customers", label: "Customers" }],
  github: [{ to: "development/deployments", label: "Deployments" }, { to: "development/builds", label: "Build failures" }, { to: "development/activity", label: "Activity" }],
  youtube: [{ to: "youtube", label: "YouTube" }],
  barclays: [{ to: "banking", label: "Banking" }],
};
