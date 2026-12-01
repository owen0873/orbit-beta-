import { afterEach, vi } from "vitest";
import { ApiError, NEEDS_SERVER, api, configureApi, route, setRpc, toApiError } from "../src/api/client";

const WS = "11111111-1111-4111-8111-111111111111";
const ID = "22222222-2222-4222-8222-222222222222";
afterEach(() => setRpc(null));

describe("route: request path -> database function", () => {
  it("maps revenue endpoints, dropping empty filters", () => {
    expect(route("GET", `/workspaces/${WS}/revenue/summary`, { from: "2026-01-01", to: "2026-01-31", compare: "previous_period", currency: "usd", source: "", product: undefined })).toEqual({
      fn: "api_revenue_summary",
      args: { p_ws: WS, p_from: "2026-01-01", p_to: "2026-01-31", p_compare: "previous_period", p_currency: "usd", p_source: null, p_product: null },
    });
    expect(route("GET", `/workspaces/${WS}/revenue/timeseries`, { interval: "week" }).fn).toBe("api_revenue_timeseries");
    expect(route("GET", `/workspaces/${WS}/revenue/breakdown`, { by: "source" }).args).toMatchObject({ p_by: "source", p_limit: 10 });
    expect(route("GET", `/workspaces/${WS}/revenue/transactions/${ID}`, {})).toEqual({ fn: "api_transaction", args: { p_ws: WS, p_id: ID } });
    expect(route("GET", `/workspaces/${WS}/revenue/transactions`, { limit: 25, cursor: "abc" }).args).toMatchObject({ p_limit: 25, p_cursor: "abc" });
  });
  it("maps customers, with the id route not swallowed by the list route", () => {
    expect(route("GET", `/workspaces/${WS}/customers/${ID}`, {}).fn).toBe("api_customer");
    expect(route("GET", `/workspaces/${WS}/customers/summary`, {}).fn).toBe("api_customer_summary");
    expect(route("GET", `/workspaces/${WS}/customers`, { sort: "spend", order: "asc", limit: 25, offset: 50 }).args).toMatchObject({ p_sort: "spend", p_order: "asc", p_limit: 25, p_offset: 50 });
  });
  it("maps writes", () => {
    expect(route("POST", "/workspaces", {}, { name: "Acme" })).toEqual({ fn: "api_create_workspace", args: { p_name: "Acme" } });
    expect(route("POST", "/workspaces/demo")).toEqual({ fn: "api_create_demo_workspace", args: {} });
    expect(route("POST", `/workspaces/${WS}/expenses`, {}, { category: "Ads", amount_cents: 500, currency: "usd", incurred_on: "2026-01-02", note: "" }).args)
      .toMatchObject({ p_category: "Ads", p_amount_cents: 500, p_note: null });
    expect(route("DELETE", `/workspaces/${WS}/expenses/${ID}`)).toEqual({ fn: "api_delete_expense", args: { p_ws: WS, p_id: ID } });
    expect(route("DELETE", `/workspaces/${WS}/integrations/${ID}`, { delete_data: true }).args).toMatchObject({ p_delete_data: true });
  });
  it("says plainly that Stripe needs a server, and rejects unknown paths", () => {
    expect(() => route("POST", `/workspaces/${WS}/integrations/stripe/connect`)).toThrow(NEEDS_SERVER);
    expect(() => route("GET", "/nope")).toThrow(ApiError);
  });
});

describe("errors", () => {
  it("turns database error codes into HTTP-like statuses with readable messages", () => {
    expect(toApiError({ code: "OR404", message: "Workspace not found" })).toMatchObject({ status: 404, message: "Workspace not found" });
    expect(toApiError({ code: "OR409", message: "Demo workspaces can't be edited" })).toMatchObject({ status: 409 });
    expect(toApiError({ code: "PGRST301", message: "JWT expired" })).toMatchObject({ status: 401 });
    expect(toApiError({ code: "PGRST202", message: "Could not find the function public.api_x" }).message).toMatch(/0005_direct_api/);
    expect(toApiError({ code: "42P01", message: 'relation "workspaces" does not exist' }).message).toMatch(/migrations/);
    expect(toApiError({ message: "TypeError: Failed to fetch" })).toMatchObject({ status: 0 });
  });
  it("calls onUnauthorized on a 401", async () => {
    const un = vi.fn(); configureApi({ onUnauthorized: un });
    setRpc(async () => { throw new ApiError(401, "expired"); });
    await expect(api("GET", "/workspaces")).rejects.toBeInstanceOf(ApiError);
    expect(un).toHaveBeenCalled();
  });
  it("passes results through", async () => {
    setRpc(async (fn, args) => ({ fn, args }));
    expect(await api("GET", "/workspaces")).toEqual({ fn: "api_list_workspaces", args: {} });
  });
});

import { toApiError as _toApiError } from "../src/api/client";
import { it as _it, expect as _expect } from "vitest";
_it("maps permission denied (42501) to 403 so users are not signed out", () => {
  _expect(_toApiError({ code: "42501", message: "permission denied for table x" }).status).toBe(403);
});
