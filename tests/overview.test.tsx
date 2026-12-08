import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, setRpc } from "../src/api/client";
import type { Integration } from "../src/api/types";
import { OverviewPage } from "../src/features/overview/OverviewPage";
import { dateLong } from "../src/lib/format";
import { bankSummary, channelSummary, devSummary, storeSummary } from "./fixtures/data";
import { integration, workspace, WS } from "./fixtures/integrations";

const cur = vi.hoisted(() => ({ ws: null as unknown }));
vi.mock("../src/workspace/WorkspaceContext", () => ({ useWorkspace: () => ({ workspace: cur.ws, workspaces: [cur.ws] }) }));

const revenueSummary = () => ({
  currency: "gbp", available_currencies: [{ currency: "gbp", net_revenue_cents: 1 }], comparison: { kind: "previous_period", start: "2026-10-05", end: "2026-11-03" },
  current: { net_revenue: 1234500, net_profit: 800000, avg_revenue_per_customer: 4100, paying_customers: 30 }, previous: {}, change: { net_revenue: 12.5, net_profit: 3 },
  mrr: { mrr_cents: 500000, active_subscriptions: 17 }, data_status: { stripe_connected: true, revenue_connected: true, has_transactions: true, last_synced_at: null }, is_demo: false,
});
const customerSummary = () => ({
  comparison: { kind: "previous_period", start: "2026-10-05", end: "2026-11-03" },
  current: { total_customers: 220, new_customers: 14, active_customers: 61, churned_customers: 3, churn_rate_pct: 1.4 }, previous: {},
  change: { total_customers: 6, new_customers: 40, active_customers: 5 }, data_status: { stripe_connected: true, revenue_connected: true, has_transactions: true, last_synced_at: null }, is_demo: false,
});

const calls: string[] = [];
let integrations: Integration[] = [];
let handlers: Record<string, () => unknown> = {};
const asked = (fn: string) => calls.includes(fn);

beforeEach(() => {
  cur.ws = workspace(); integrations = []; calls.length = 0;
  handlers = {
    api_integrations: () => integrations,
    api_revenue_summary: revenueSummary, api_customer_summary: customerSummary, api_store_summary: () => storeSummary(),
    api_channel_summary: () => channelSummary(), api_dev_summary: () => devSummary(), api_bank_summary: () => bankSummary(),
  };
  setRpc(async (fn) => {
    calls.push(fn);
    const h = handlers[fn];
    if (!h) throw new ApiError(500, `test: nothing set up for ${fn}`);
    return h();
  });
});
afterEach(() => setRpc(null));

function show() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[`/${WS}/overview`]}><Routes><Route path="/:ws/overview" element={<OverviewPage />} /></Routes></MemoryRouter>
    </QueryClientProvider>,
  );
}
const row = (name: string) => screen.queryByRole("region", { name });
const kpi = (section: HTMLElement | null, label: string) => within(within(section as HTMLElement).getByText(label, { selector: ".kpi-label" }).closest(".kpi") as HTMLElement);
const titles = () => screen.getAllByRole("region").map((r) => r.getAttribute("aria-label"));
const everything = () => [
  integration({ provider: "stripe" }), integration({ provider: "shopify" }), integration({ provider: "github" }),
  integration({ provider: "youtube" }), integration({ provider: "barclays" }),
];

describe("Overview", () => {
  it("invites you to connect something when nothing is connected, and asks for no numbers", async () => {
    show();
    expect(await screen.findByText("Connect your first service")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Go to Integrations" })).toHaveAttribute("href", `/${WS}/integrations`);
    expect(screen.queryAllByRole("region")).toHaveLength(0);
    expect(calls.filter((c) => c.endsWith("_summary"))).toEqual([]);
  });

  it("a connection that was disconnected doesn't count", async () => {
    integrations = [integration({ provider: "stripe", status: "disconnected" })];
    show();
    expect(await screen.findByText("Connect your first service")).toBeInTheDocument();
    expect(asked("api_revenue_summary")).toBe(false);
  });

  it("shows only the rows for what is connected, and asks only for those", async () => {
    integrations = [integration({ provider: "stripe" })];
    show();
    await screen.findByRole("region", { name: "Revenue" });
    expect(titles()).toEqual(["Revenue", "Customers"]);
    await waitFor(() => expect(asked("api_customer_summary")).toBe(true));
    for (const fn of ["api_store_summary", "api_channel_summary", "api_dev_summary", "api_bank_summary"]) expect(asked(fn)).toBe(false);
  });

  it.each([
    ["shopify", ["Revenue", "Customers", "Store"]],
    ["youtube", ["YouTube"]],
    ["github", ["Development"]],
  ] as const)("%s adds its own rows", async (provider, expected) => {
    integrations = [integration({ provider })];
    show();
    await screen.findByRole("region", { name: expected[0] });
    expect(titles()).toEqual(expected);
  });

  it("shows every row, in a sensible order, when everything is connected and you are the owner", async () => {
    integrations = everything();
    show();
    await screen.findByRole("region", { name: "Banking" });
    expect(titles()).toEqual(["Revenue", "Customers", "Store", "YouTube", "Development", "Banking"]);
  });

  it("puts the real numbers in each row", async () => {
    integrations = everything();
    show();
    await waitFor(() => expect(kpi(row("Revenue"), "Net revenue").getByText("£12,345.00")).toBeInTheDocument());
    expect(kpi(row("Revenue"), "Net revenue").getByText("+12.5%")).toBeInTheDocument();
    expect(kpi(row("Revenue"), "MRR").getByText("£5,000.00")).toBeInTheDocument();
    expect(kpi(row("Revenue"), "MRR").getByText("17 active subscriptions")).toBeInTheDocument();
    expect(kpi(row("Revenue"), "Net profit").getByText("£8,000.00")).toBeInTheDocument();
    expect(kpi(row("Revenue"), "Revenue / customer").getByText("30 paying customers")).toBeInTheDocument();
    await waitFor(() => expect(kpi(row("Customers"), "Total customers").getByText("220")).toBeInTheDocument());
    expect(kpi(row("Customers"), "New customers").getByText("14")).toBeInTheDocument();
    await waitFor(() => expect(kpi(row("Store"), "Net sales").getByText("£12,145.00")).toBeInTheDocument());
    expect(kpi(row("Store"), "Orders").getByText("120")).toBeInTheDocument();
    await waitFor(() => expect(kpi(row("YouTube"), "Subscribers").getByText("12,500")).toBeInTheDocument());
    expect(within(row("YouTube") as HTMLElement).getByText("Acme Channel")).toBeInTheDocument();
    expect(kpi(row("YouTube"), "Views").getByText("52,000")).toBeInTheDocument();
    expect(kpi(row("YouTube"), "Watch time").getByText("3,100 h")).toBeInTheDocument();
    await waitFor(() => expect(kpi(row("Development"), "Deployments").getByText("24")).toBeInTheDocument());
    expect(kpi(row("Development"), "Failed").getByText("2")).toBeInTheDocument();
    await waitFor(() => expect(kpi(row("Banking"), "Balance").getByText("£17,500.00")).toBeInTheDocument());
    expect(kpi(row("Banking"), "Balance").getByText("2 accounts")).toBeInTheDocument();
    expect(kpi(row("Banking"), "Money in").getByText("£3,000.00")).toBeInTheDocument();
  });

  it("each row links to its own page", async () => {
    integrations = everything();
    show();
    await screen.findByRole("region", { name: "Banking" });
    const link = (title: string, name: string) => within(row(title) as HTMLElement).getByRole("link", { name });
    expect(link("Revenue", "Open revenue")).toHaveAttribute("href", `/${WS}/revenue`);
    expect(link("Customers", "Open customers")).toHaveAttribute("href", `/${WS}/customers`);
    expect(link("Store", "Open store")).toHaveAttribute("href", `/${WS}/store`);
    expect(link("YouTube", "Open youtube")).toHaveAttribute("href", `/${WS}/youtube`);
    expect(link("Development", "Open development")).toHaveAttribute("href", `/${WS}/development/deployments`);
    expect(link("Banking", "Open banking")).toHaveAttribute("href", `/${WS}/banking`);
  });

  it.each(["admin", "owner"])("a %s sees banking", async (role) => {
    cur.ws = workspace({ role: role as "admin" });
    integrations = [integration({ provider: "barclays" })];
    show();
    expect(await screen.findByRole("region", { name: "Banking" })).toBeInTheDocument();
    expect(screen.getByText("Visible to owners and admins only")).toBeInTheDocument();
  });

  it.each(["member", "viewer"])("a %s never sees banking, and nothing about it is even requested", async (role) => {
    cur.ws = workspace({ role: role as "member" });
    integrations = [integration({ provider: "stripe" }), integration({ provider: "barclays" })];
    show();
    await screen.findByRole("region", { name: "Revenue" });
    await waitFor(() => expect(asked("api_customer_summary")).toBe(true));
    expect(row("Banking")).toBeNull();
    expect(screen.queryByText("Visible to owners and admins only")).toBeNull();
    expect(asked("api_bank_summary")).toBe(false);
  });

  it("a demo workspace shows every row without any connection", async () => {
    cur.ws = workspace({ is_demo: true });
    show();
    await screen.findByRole("region", { name: "Banking" });
    expect(titles()).toEqual(["Revenue", "Customers", "Store", "YouTube", "Development", "Banking"]);
    expect(screen.queryByText("Connect your first service")).toBeNull();
  });

  it("says when each source last synced, using the newest", async () => {
    integrations = [integration({ provider: "stripe", last_synced_at: new Date(Date.now() - 3 * 3600_000).toISOString() }), integration({ provider: "github", last_synced_at: new Date(Date.now() - 2 * 60_000).toISOString() })];
    show();
    expect(await screen.findByText("Last sync 2m ago")).toBeInTheDocument();
  });

  it("warns when a connection is broken, saying why", async () => {
    integrations = [integration({ provider: "stripe", status: "error", last_error: "Invalid API key" }), integration({ provider: "github" })];
    show();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("A connection needs attention.");
    expect(alert).toHaveTextContent("Stripe: Invalid API key");
    expect(within(alert).getByRole("link", { name: "Open integrations" })).toHaveAttribute("href", `/${WS}/integrations`);
    expect(alert).not.toHaveTextContent("imported YouTube data is deleted"); // that only applies to YouTube
  });

  it("counts several broken connections, and gives a YouTube one its deadline", async () => {
    integrations = [
      integration({ provider: "stripe", status: "error", last_error: null }),
      integration({ provider: "youtube", status: "error", last_error: "Google says access was revoked.", error_since: "2026-12-01T00:00:00Z" }),
    ];
    show();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("2 connections need attention.");
    expect(alert).toHaveTextContent("Stripe: BLOOM can't reach it any more.");
    expect(alert).toHaveTextContent(`YouTube: Google says access was revoked. Reconnect by ${dateLong("2026-12-26T00:00:00Z")} or the imported YouTube data is deleted.`);
  });

  it("says when an import is still under way", async () => {
    integrations = [integration({ provider: "stripe", syncing: true })];
    show();
    expect(await screen.findByText(/BLOOM is still importing from Stripe\. These numbers fill in as it goes\./)).toBeInTheDocument();
  });

  it("one row failing doesn't take the rest down, and can be retried", async () => {
    integrations = [integration({ provider: "stripe" }), integration({ provider: "shopify" })];
    let fail = true;
    handlers.api_store_summary = () => { if (fail) throw new ApiError(500, "Shopify numbers aren't available."); return storeSummary(); };
    show();
    const store = await screen.findByRole("region", { name: "Store" });
    expect(await within(store).findByRole("alert")).toHaveTextContent("Shopify numbers aren't available.");
    await waitFor(() => expect(kpi(row("Revenue"), "Net revenue").getByText("£12,345.00")).toBeInTheDocument());
    fail = false;
    await userEvent.click(within(store).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(kpi(row("Store"), "Net sales").getByText("£12,145.00")).toBeInTheDocument());
  });

  it("shows an error, with a retry, when the list of connections can't be read", async () => {
    let fail = true;
    handlers.api_integrations = () => { if (fail) throw new ApiError(500, "The database is busy."); return [integration({ provider: "stripe" })]; };
    show();
    expect(await screen.findByRole("alert")).toHaveTextContent("The database is busy.");
    fail = false;
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("region", { name: "Revenue" })).toBeInTheDocument();
  });
});
