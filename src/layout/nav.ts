import type { ComponentType, SVGProps } from "react";
import { IconBriefcase, IconCode, IconMegaphone, IconNews } from "../components/icons";
import { NEWS_SECTIONS } from "../features/news/sections";

export type NavItem = {
  label: string;
  /** path inside the workspace */
  to: string;
  end?: boolean;
  soon?: boolean;
  /** only workspace owners and admins see this page (bank data is that private) */
  admin?: boolean;
};
export type NavSection = { id: string; label: string; icon: ComponentType<SVGProps<SVGSVGElement>>; items: NavItem[] };

/** The sidebar: four parts, each with its own subsections. */
export const NAV: NavSection[] = [
  {
    id: "business", label: "Business", icon: IconBriefcase,
    items: [
      { label: "Revenue", to: "revenue" },
      { label: "Customers", to: "customers" },
      { label: "Store", to: "store" },
      { label: "YouTube", to: "youtube" },
      { label: "Banking", to: "banking", admin: true },
      { label: "Integrations", to: "integrations" },
    ],
  },
  {
    id: "development", label: "Development", icon: IconCode,
    items: [
      { label: "Deployments", to: "development/deployments" },
      { label: "Build failures", to: "development/builds" },
      { label: "Activity", to: "development/activity" },
      { label: "Deploys beside revenue", to: "development/deploys-revenue" },
      { label: "Delivery rhythm", to: "development/delivery" },
    ],
  },
  {
    id: "news", label: "News", icon: IconNews,
    items: NEWS_SECTIONS.map((s) => ({ label: s.label, to: s.path, end: true })),
  },
  {
    id: "ads", label: "Ads", icon: IconMegaphone,
    items: [
      { label: "Campaigns", to: "ads/campaigns", soon: true },
      { label: "Spend & returns", to: "ads/spend", soon: true },
      { label: "Audiences", to: "ads/audiences", soon: true },
    ],
  },
];

export const canManage = (role: string | null | undefined) => role === "owner" || role === "admin";

/** The sidebar for one person: pages that are only for owners and admins are left out for everyone else. */
export function navFor(role: string | null | undefined): NavSection[] {
  const admin = canManage(role);
  return NAV.map((s) => ({ ...s, items: s.items.filter((i) => !i.admin || admin) }));
}

/** Which part of the sidebar a URL belongs to ("/<workspace>/news/business" -> "news"). */
export function sectionForPath(pathname: string, base: string): string | undefined {
  const rest = pathname.startsWith(base + "/") ? pathname.slice(base.length + 1).replace(/\/+$/, "") : "";
  return NAV.find((s) => s.items.some((i) => rest === i.to || rest.startsWith(i.to + "/")))?.id;
}
