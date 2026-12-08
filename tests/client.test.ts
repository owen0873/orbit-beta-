import { afterEach, vi } from "vitest";
import { ApiError, api, configureApi, route, setRpc, toApiError } from "../src/api/client";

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
  it("maps the store, channel, bank and development reads", () => {
    expect(route("GET", `/workspaces/${WS}/store/summary`, { from: "2026-01-01", to: "2026-01-31", currency: "gbp" })).toEqual({
      fn: "api_store_summary", args: { p_ws: WS, p_from: "2026-01-01", p_to: "2026-01-31", p_compare: "previous_period", p_currency: "gbp" },
    });
    expect(route("GET", `/workspaces/${WS}/store/timeseries`, { interval: "week" }).fn).toBe("api_store_timeseries");
    expect(route("GET", `/workspaces/${WS}/store/products`, { sort: "units", q: "tee", limit: 15, offset: 30 }).args).toMatchObject({ p_sort: "units", p_q: "tee", p_limit: 15, p_offset: 30 });
    expect(route("GET", `/workspaces/${WS}/store/orders`, { status: "paid", cursor: "c1" }).args).toMatchObject({ p_status: "paid", p_cursor: "c1", p_limit: 25 });
    expect(route("GET", `/workspaces/${WS}/channel/summary`, { channel: "UC1" })).toEqual({ fn: "api_channel_summary", args: { p_ws: WS, p_from: null, p_to: null, p_compare: "previous_period", p_channel: "UC1" } });
    expect(route("GET", `/workspaces/${WS}/channel/timeseries`, { interval: "day" }).fn).toBe("api_channel_timeseries");
    expect(route("GET", `/workspaces/${WS}/bank/summary`, {}).fn).toBe("api_bank_summary");
    expect(route("GET", `/workspaces/${WS}/bank/timeseries`, { currency: "gbp", account: ID }).args).toMatchObject({ p_currency: "gbp", p_account: ID });
    // the account goes where the function expects it, not into the date slot
    expect(route("GET", `/workspaces/${WS}/bank/transactions`, { from: "2026-11-01", to: "2026-12-31", direction: "in", account: ID, currency: "eur" }).args).toEqual({
      p_ws: WS, p_account: ID, p_from: "2026-11-01", p_to: "2026-12-31", p_direction: "in", p_q: null, p_currency: "eur", p_limit: 25, p_cursor: null,
    });
    expect(route("GET", `/workspaces/${WS}/dev/summary`, { repo: ID }).args).toMatchObject({ p_repo: ID, p_compare: "previous_period" });
    expect(route("GET", `/workspaces/${WS}/dev/timeseries`, { interval: "month" }).fn).toBe("api_dev_timeseries");
    expect(route("GET", `/workspaces/${WS}/dev/deployments`, { kind: "build", status: "failed" }).args).toMatchObject({ p_kind: "build", p_status: "failed" });
    expect(route("GET", `/workspaces/${WS}/dev/activity`, { type: "commit" }).args).toMatchObject({ p_type: "commit" });
    expect(route("GET", `/workspaces/${WS}/dev/repositories`, {})).toEqual({ fn: "api_repositories", args: { p_ws: WS } });
    expect(route("POST", `/workspaces/${WS}/dev/repositories/${ID}/tracking`, {}, { enabled: false })).toEqual({ fn: "api_set_repository_tracking", args: { p_ws: WS, p_repo: ID, p_enabled: false } });
    expect(route("POST", `/workspaces/${WS}/dev/repositories/${ID}/tracking`, {}, {}).args).toMatchObject({ p_enabled: true });
  });
  it("rejects unknown paths, and no longer pretends connecting an account is a database call", () => {
    expect(() => route("GET", "/nope")).toThrow(ApiError);
    expect(() => route("POST", `/workspaces/${WS}/integrations/stripe/connect`)).toThrow(ApiError);
  });
});

describe("team and account routes", () => {
  const ws = "11111111-1111-1111-1111-111111111111";
  const user = "22222222-2222-2222-2222-222222222222";
  const inv = "33333333-3333-3333-3333-333333333333";
  it("maps each request to its database function and arguments", () => {
    expect(route("GET", `/workspaces/${ws}/members`)).toEqual({ fn: "api_list_members", args: { p_ws: ws } });
    expect(route("GET", `/workspaces/${ws}/invites`)).toEqual({ fn: "api_list_invites", args: { p_ws: ws } });
    expect(route("POST", `/workspaces/${ws}/invites`, {}, { email: "a@b.co", role: "viewer" })).toEqual({ fn: "api_create_invite", args: { p_ws: ws, p_email: "a@b.co", p_role: "viewer" } });
    expect(route("DELETE", `/workspaces/${ws}/invites/${inv}`)).toEqual({ fn: "api_revoke_invite", args: { p_ws: ws, p_id: inv } });
    expect(route("POST", `/workspaces/${ws}/members/${user}/role`, {}, { role: "admin" })).toEqual({ fn: "api_set_member_role", args: { p_ws: ws, p_user: user, p_role: "admin" } });
    expect(route("DELETE", `/workspaces/${ws}/members/${user}`)).toEqual({ fn: "api_remove_member", args: { p_ws: ws, p_user: user } });
    expect(route("POST", `/workspaces/${ws}/leave`)).toEqual({ fn: "api_leave_workspace", args: { p_ws: ws } });
    expect(route("POST", `/workspaces/${ws}/transfer`, {}, { user_id: user })).toEqual({ fn: "api_transfer_ownership", args: { p_ws: ws, p_user: user } });
    expect(route("POST", `/workspaces/${ws}/rename`, {}, { name: "New" })).toEqual({ fn: "api_rename_workspace", args: { p_ws: ws, p_name: "New" } });
    expect(route("POST", `/workspaces/${ws}/delete`)).toEqual({ fn: "api_delete_workspace", args: { p_ws: ws } });
    expect(route("POST", "/invites/preview", {}, { token: "t" })).toEqual({ fn: "api_invite_preview", args: { p_token: "t" } });
    expect(route("POST", "/invites/accept", {}, { token: "t" })).toEqual({ fn: "api_accept_invite", args: { p_token: "t" } });
    expect(route("POST", "/account/delete", {}, { email: "me@x.co" })).toEqual({ fn: "api_delete_account", args: { p_confirm_email: "me@x.co" } });
  });
  it("keeps deleting a demo workspace on its own route, apart from deleting a real one", () => {
    expect(route("DELETE", `/workspaces/${ws}`)).toEqual({ fn: "api_delete_demo_workspace", args: { p_ws: ws } });
  });
});

describe("errors", () => {
  it("turns database error codes into HTTP-like statuses with readable messages", () => {
    expect(toApiError({ code: "OR404", message: "Workspace not found" })).toMatchObject({ status: 404, message: "Workspace not found" });
    expect(toApiError({ code: "OR409", message: "Demo workspaces can't be edited" })).toMatchObject({ status: 409 });
    expect(toApiError({ code: "PGRST301", message: "JWT expired" })).toMatchObject({ status: 401 });
    expect(toApiError({ code: "PGRST202", message: "Could not find the function public.api_x" }).message).toMatch(/newest script in migrations/);
    // it names the script that adds the missing function
    expect(toApiError({ code: "PGRST202", message: "Could not find the function public.api_list_members(p_ws) in the schema cache" }).message).toMatch(/0007_team_and_account\.sql/);
    expect(toApiError({ code: "PGRST202", message: "Could not find the function public.api_store_summary(p_ws) in the schema cache" }).message).toMatch(/0006_integrations\.sql/);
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
