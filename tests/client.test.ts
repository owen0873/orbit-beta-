import { afterEach, vi } from "vitest";
import { ApiError, api, configureApi, qs } from "../src/api/client";

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
afterEach(() => vi.unstubAllGlobals());

describe("api client", () => {
  it("builds query strings and skips empty values", () => {
    expect(qs({ a: 1, b: undefined, c: "", d: null, e: "x y" })).toBe("?a=1&e=x+y");
    expect(qs({})).toBe("");
  });
  it("sends the bearer token and parses JSON", async () => {
    configureApi({ getToken: async () => "tok" });
    const f = vi.fn().mockResolvedValue(json(200, { ok: true }));
    vi.stubGlobal("fetch", f);
    expect(await api("GET", "/x", { query: { from: "2026-01-01" } })).toEqual({ ok: true });
    const [url, init] = f.mock.calls[0];
    expect(url).toContain("/x?from=2026-01-01");
    expect(init.headers.Authorization).toBe("Bearer tok");
  });
  it("turns FastAPI errors into readable messages", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json(409, { detail: "A sync is already running" })));
    await expect(api("POST", "/x")).rejects.toMatchObject({ status: 409, message: "A sync is already running" });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json(422, { detail: [{ msg: "bad amount" }] })));
    await expect(api("POST", "/x")).rejects.toThrow("bad amount");
  });
  it("reports an unreachable backend clearly and signals 401s", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("failed")));
    await expect(api("GET", "/x")).rejects.toThrow(/Can't reach/);
    const un = vi.fn(); configureApi({ onUnauthorized: un });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json(401, { detail: "Not authenticated" })));
    await expect(api("GET", "/x")).rejects.toBeInstanceOf(ApiError);
    expect(un).toHaveBeenCalled();
  });
  it("handles 204", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 204 })));
    expect(await api("DELETE", "/x")).toBeUndefined();
  });
});
